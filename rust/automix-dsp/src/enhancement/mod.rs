//! Real-time playback DSP. The caller retains the original PCM on failure.

#[cfg(feature = "hrtf")]
mod hrtf;
mod loudness;
mod spectral;

use crate::{KNEE, limit, linear_gain};
use automix_core::Frame;
use loudness::Meter;
use spectral::{HOP, Spectral};
use std::f32::consts::TAU;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SpatialMode {
    #[default]
    Off,
    Soft,
    Immersive,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Hrtf {
    #[default]
    Kemar,
    Ku100,
    Cipic,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Comparison {
    Original,
    #[default]
    Effects,
    Matched,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Settings {
    pub enhance: bool,
    pub spatial: SpatialMode,
    pub hrtf: Hrtf,
    pub comparison: Comparison,
}

impl Settings {
    pub fn enabled(self) -> bool {
        self.enhance || self.spatial != SpatialMode::Off
    }
}

pub fn hrtf_available() -> bool {
    #[cfg(feature = "hrtf")]
    {
        hrtf::available()
    }
    #[cfg(not(feature = "hrtf"))]
    {
        false
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ProcessingError {
    UnsupportedRate,
    UnavailableHrtf,
    InvalidAudio,
}

struct Stage {
    filter: Frame,
    crossfeed: f32,
    reflection: f32,
    reflections: Box<[f32]>,
    taps: [usize; 3],
    cursor: usize,
}

impl Stage {
    fn new(rate: u32) -> Self {
        let tap = |ms: usize| (rate as usize * ms / 1000).max(1);
        let taps = [tap(11), tap(19), tap(31)];
        Self {
            filter: [0.0; 2],
            crossfeed: 1.0 - (-TAU * 700.0 / rate as f32).exp(),
            reflection: 0.0,
            reflections: vec![0.0; taps[2] + 1].into_boxed_slice(),
            taps,
            cursor: 0,
        }
    }

    fn reset(&mut self) {
        self.filter = [0.0; 2];
        self.reflection = 0.0;
        self.reflections.fill(0.0);
        self.cursor = 0;
    }

    fn process(&mut self, frame: Frame) -> Frame {
        // Bauer-style crossfeed: take a low-pass copy from the other ear and
        // subtract the same low-pass energy from this ear. The sum stays dry.
        for (low, sample) in self.filter.iter_mut().zip(frame) {
            *low += self.crossfeed * (sample - *low);
        }
        let cross = 0.12 * (self.filter[0] - self.filter[1]);
        let mid = (frame[0] + frame[1]) * 0.5;
        let side = ((frame[0] - frame[1]) * 0.5 - cross) * 1.08;
        let len = self.reflections.len();
        let [early, middle, late] = self
            .taps
            .map(|delay| self.reflections[(self.cursor + len - delay) % len]);
        self.reflection += 0.28 * (late - self.reflection);
        self.reflections[self.cursor] = side + 0.29 * self.reflection;
        self.cursor = (self.cursor + 1) % len;
        let side = side + 0.025 * early - 0.015 * middle + 0.012 * self.reflection;
        [mid + side, mid - side]
    }
}

/// One state per audio sink. Feed samples in order at the source sample rate.
/// Frame count stays constant. All positions, including Off, use the same
/// 512-frame delay so toggling an effect mixes phase-aligned audio.
pub struct Enhancement {
    #[cfg(feature = "hrtf")]
    scene: Option<hrtf::Scene>,
    #[cfg(feature = "hrtf")]
    rate: u32,
    rendered: Settings,
    warmup: u8,
    stage: Stage,
    spectral: Spectral,
    normal_meter: Meter,
    original_meter: Meter,
    matched_meter: Meter,
    block: [Frame; HOP],
    raw: [Frame; HOP],
    dry: [Frame; HOP],
    wet: [Frame; HOP],
    matched: [Frame; HOP],
    offset: usize,
    effects_mix: f32,
    matched_mix: f32,
    norm_gain: f32,
    target_norm_gain: f32,
    match_gain: f32,
    target_match_gain: Option<f32>,
    match_limited: bool,
    fade: f32,
}

impl Enhancement {
    pub const LATENCY_FRAMES: usize = 2 * HOP;

    pub fn new(rate: u32) -> Result<Self, ProcessingError> {
        if !(8_000..=192_000).contains(&rate) {
            return Err(ProcessingError::UnsupportedRate);
        }
        Ok(Self {
            #[cfg(feature = "hrtf")]
            scene: None,
            #[cfg(feature = "hrtf")]
            rate,
            rendered: Settings::default(),
            warmup: 0,
            stage: Stage::new(rate),
            spectral: Spectral::new(rate),
            normal_meter: Meter::new(rate),
            original_meter: Meter::new(rate),
            matched_meter: Meter::new(rate),
            block: [[0.0; 2]; HOP],
            raw: [[0.0; 2]; HOP],
            dry: [[0.0; 2]; HOP],
            wet: [[0.0; 2]; HOP],
            matched: [[0.0; 2]; HOP],
            offset: 0,
            effects_mix: 0.0,
            matched_mix: 0.0,
            norm_gain: 1.0,
            target_norm_gain: 1.0,
            match_gain: 1.0,
            target_match_gain: None,
            match_limited: false,
            fade: 1.0 / (0.025 * rate as f32),
        })
    }

    pub fn process(
        &mut self,
        pcm: &mut [Frame],
        settings: Settings,
    ) -> Result<(), ProcessingError> {
        if settings.spatial == SpatialMode::Immersive && !hrtf_available() {
            return Err(ProcessingError::UnavailableHrtf);
        }
        if pcm.iter().flatten().any(|sample| !sample.is_finite()) {
            return Err(ProcessingError::InvalidAudio);
        }
        let render = Settings {
            comparison: Comparison::Effects,
            ..settings
        };
        for frame in pcm {
            let mixing = self.effects_mix > 0.0 || self.matched_mix > 0.0;
            if self.offset == 0 && !mixing && render != self.rendered {
                self.change_mode(render)?;
            }
            let index = self.offset;
            let raw = *frame;
            let dry = self.dry[index];
            let wet = self.wet[index];
            let matched = self.matched[index];
            self.dry[index] = self.raw[index];
            self.raw[index] = raw;
            if self.rendered.enabled() {
                self.block[index] = if self.rendered.spatial == SpatialMode::Soft {
                    self.stage.process(raw)
                } else {
                    raw
                };
                if self.warmup == 0 {
                    self.original_meter.push(dry);
                    self.matched_meter.push(matched);
                }
            }
            let want_wet = self.warmup == 0 && render == self.rendered && self.rendered.enabled();
            self.effects_mix = approach(
                self.effects_mix,
                f32::from(want_wet && settings.comparison == Comparison::Effects),
                self.fade,
            );
            self.matched_mix = approach(
                self.matched_mix,
                f32::from(
                    want_wet && self.match_ready() && settings.comparison == Comparison::Matched,
                ),
                self.fade,
            );
            let effects_mix = self.effects_mix;
            let matched_mix = self.matched_mix.min(1.0 - effects_mix);
            let matched = if self.rendered.enabled() {
                self.limit_matched(matched)
            } else {
                matched
            };
            *frame = if effects_mix == 0.0 && matched_mix == 0.0 {
                dry
            } else {
                let dry_mix = 1.0 - effects_mix - matched_mix;
                std::array::from_fn(|channel| {
                    dry[channel] * dry_mix
                        + wet[channel] * effects_mix
                        + matched[channel] * matched_mix
                })
            };
            self.offset += 1;
            if self.offset == HOP {
                if self.rendered.enabled() {
                    self.finish_block()?;
                    self.update_match_gain();
                }
                self.offset = 0;
                self.warmup = self.warmup.saturating_sub(1);
            }
        }
        Ok(())
    }

    fn change_mode(&mut self, render: Settings) -> Result<(), ProcessingError> {
        #[cfg(feature = "hrtf")]
        {
            self.scene = if render.spatial == SpatialMode::Immersive {
                Some(hrtf::Scene::new(self.rate, render.hrtf)?)
            } else {
                None
            };
        }
        self.spectral.reset();
        if render.spatial == SpatialMode::Soft && self.rendered.spatial != SpatialMode::Soft {
            self.stage.reset();
        }
        self.restart_loudness();
        if !self.rendered.enhance || !render.enhance {
            self.norm_gain = 1.0;
            self.target_norm_gain = 1.0;
        }
        self.rendered = render;
        self.warmup = 2;
        Ok(())
    }

    fn finish_block(&mut self) -> Result<(), ProcessingError> {
        #[cfg(feature = "hrtf")]
        if let Some(scene) = self.scene.as_mut() {
            scene.process(&mut self.block)?;
        }
        let mut repair = [[0.0; 2]; HOP];
        self.spectral.process(
            &self.block,
            &self.raw,
            &mut self.wet,
            &mut repair,
            self.rendered.enhance,
        );
        for (index, frame) in self.wet.iter_mut().enumerate() {
            let matched = std::array::from_fn(|channel| frame[channel] + repair[index][channel]);
            if self.rendered.enhance {
                self.normal_meter.push(matched);
                self.norm_gain = approach(self.norm_gain, self.target_norm_gain, self.fade * 0.04);
                *frame = matched.map(|sample| sample * self.norm_gain);
            }
            self.matched[index] = matched;
            *frame = limit(*frame);
        }
        self.target_norm_gain = self
            .normal_meter
            .lufs
            .map(|lufs| linear_gain((-23.0 - lufs).clamp(-24.0, 6.0)))
            .unwrap_or(self.target_norm_gain);
        Ok(())
    }

    fn update_match_gain(&mut self) {
        if let Some((original, processed)) = self.original_meter.lufs.zip(self.matched_meter.lufs) {
            // Leave a small margin for gating and PCM rounding.
            let target = linear_gain(original - processed - 0.1);
            if !self.match_ready() {
                self.match_gain = target;
            }
            self.target_match_gain = Some(target);
        }
    }

    fn limit_matched(&mut self, frame: Frame) -> Frame {
        if let Some(target) = self.target_match_gain {
            self.match_gain = approach(self.match_gain, target, self.fade * 0.04);
        }
        let compensated = frame.map(|sample| sample * self.match_gain);
        self.match_limited |=
            self.match_ready() && compensated.iter().any(|sample| sample.abs() > KNEE);
        limit(compensated)
    }

    pub fn match_ready(&self) -> bool {
        self.target_match_gain.is_some()
    }

    pub fn match_limited(&self) -> bool {
        self.match_limited
    }

    /// Start a new programme measurement while retaining B's normalizer gain.
    pub fn restart_loudness(&mut self) {
        self.normal_meter.reset();
        self.matched_meter.reset();
        self.original_meter.reset();
        self.target_match_gain = None;
        self.match_limited = false;
    }
}

fn approach(value: f32, target: f32, step: f32) -> f32 {
    value + (target - value).clamp(-step, step)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    #[test]
    fn spatial_soft_keeps_the_mono_fold_and_crossfeeds_hard_pans() {
        let mut stage = Stage::new(RATE);
        let mut opposite = 0.0_f32;
        for i in 0..RATE {
            let input = 0.6 * (TAU * 300.0 * i as f32 / RATE as f32).sin();
            let [left, right] = stage.process([input, 0.0]);
            assert!((left + right - input).abs() < 1e-6);
            opposite = opposite.max(right.abs());
        }
        assert!(opposite > 0.05);
    }

    #[test]
    fn comparison_keeps_original_level_and_broadcast_normalization() {
        let mut dsp = Enhancement::new(RATE).unwrap();
        let mut settings = Settings {
            enhance: true,
            spatial: SpatialMode::Soft,
            ..Settings::default()
        };
        let mut response = [[0.0; 2]; HOP];
        let mut clock = 0;
        let levels = [
            Comparison::Effects,
            Comparison::Matched,
            Comparison::Original,
        ]
        .map(|position| {
            settings.comparison = position;
            let mut meter = Meter::new(RATE);
            for block in 0..500 {
                for frame in &mut response {
                    let phase = TAU * 1000.0 * clock as f32 / RATE as f32;
                    *frame = [0.55 * phase.sin(), 0.0];
                    clock = (clock + 1) % RATE;
                }
                dsp.process(&mut response, settings).unwrap();
                if block >= 160 {
                    for frame in response {
                        meter.push(frame);
                    }
                }
            }
            meter.lufs.unwrap()
        });
        let [effects, matched, original] = levels;
        assert!((effects + 23.0).abs() < 0.5, "{levels:?}");
        assert!(
            matched <= original && original - matched < 0.5,
            "{levels:?}"
        );
        assert!(original > effects + 10.0, "{levels:?}");
    }

    #[test]
    fn comparison_switches_share_a_delay_without_silence_or_gain_steps() {
        let mut dsp = Enhancement::new(RATE).unwrap();
        let mut settings = Settings {
            spatial: SpatialMode::Soft,
            ..Settings::default()
        };
        let mut previous = 0.5;
        let mut clock = 0;
        let signal = |frame: usize| 0.5 + 0.06 * (TAU * 173.0 * frame as f32 / RATE as f32).sin();
        let mut preroll = [[0.0; 2]; Enhancement::LATENCY_FRAMES];
        for frame in &mut preroll {
            clock += 1;
            *frame = [signal(clock); 2];
        }
        dsp.process(&mut preroll, settings).unwrap();
        for position in [
            Comparison::Effects,
            Comparison::Matched,
            Comparison::Original,
            Comparison::Matched,
            Comparison::Effects,
        ] {
            settings.comparison = position;
            for block_index in 0..120 {
                let mut block = std::array::from_fn::<_, HOP, _>(|_| {
                    clock += 1;
                    [signal(clock); 2]
                });
                dsp.process(&mut block, settings).unwrap();
                for (index, frame) in block.into_iter().enumerate() {
                    assert!(frame[0] > 0.4 && (frame[0] - previous).abs() < 0.02);
                    if position == Comparison::Original && block_index >= 5 {
                        assert_eq!(
                            frame[0],
                            signal(clock + index + 1 - HOP - Enhancement::LATENCY_FRAMES)
                        );
                    }
                    previous = frame[0];
                }
            }
        }
    }

    #[test]
    fn all_positions_delay_by_exactly_512_frames() {
        for comparison in [
            Comparison::Original,
            Comparison::Effects,
            Comparison::Matched,
        ] {
            let mut dsp = Enhancement::new(RATE).unwrap();
            let settings = Settings {
                spatial: SpatialMode::Soft,
                comparison,
                ..Settings::default()
            };
            let mut tone = [[0.0; 2]; HOP];
            for _ in 0..100 {
                for (index, frame) in tone.iter_mut().enumerate() {
                    *frame = [0.2 * (TAU * index as f32 / HOP as f32).sin(); 2];
                }
                dsp.process(&mut tone, settings).unwrap();
            }
            assert!(dsp.match_ready());
            dsp.process(&mut [[0.0; 2]; 2048], settings).unwrap();
            let mut buffer = [[0.0; 2]; 1024];
            buffer[0] = [0.2, 0.2];
            dsp.process(&mut buffer, settings).unwrap();
            assert_eq!(buffer.iter().position(|sample| sample[0] != 0.0), Some(512));
        }
    }

    #[test]
    fn matched_peaks_use_the_existing_limiter_and_reset_for_next_track() {
        let mut dsp = Enhancement::new(RATE).unwrap();
        dsp.target_match_gain = Some(1.2);
        dsp.match_gain = 1.2;
        let input = [0.95, -0.48];
        assert_eq!(
            dsp.limit_matched(input),
            limit(input.map(|sample| sample * 1.2))
        );
        assert!(dsp.match_limited());
        dsp.restart_loudness();
        assert!(!dsp.match_ready());
        assert!(!dsp.match_limited());
    }

    #[test]
    fn clean_bypass_preserves_samples_and_invalid_input_is_rejected_before_write() {
        let mut dsp = Enhancement::new(RATE).unwrap();
        let active = Settings {
            enhance: true,
            ..Settings::default()
        };
        let mut buffer = [[0.83, -0.11], [f32::NAN, 0.0]];
        assert_eq!(
            dsp.process(&mut buffer, active),
            Err(ProcessingError::InvalidAudio)
        );
        assert_eq!(buffer[0], [0.83, -0.11]);
    }

    #[test]
    fn original_is_exact_from_start_through_live_mode_changes_and_drain() {
        let mut dsp = Enhancement::new(RATE).unwrap();
        let original = |i: usize| [0.8 * (TAU * 257.0 * i as f32 / 1024.0).sin(), -0.9375];
        let mut seen = 0;
        let mut configurations = vec![SpatialMode::Soft, SpatialMode::Off];
        if hrtf_available() {
            configurations.push(SpatialMode::Immersive);
        }
        configurations.push(SpatialMode::Off);
        for spatial in configurations {
            let settings = Settings {
                enhance: spatial != SpatialMode::Off,
                spatial,
                comparison: Comparison::Original,
                ..Settings::default()
            };
            // Irregular packet sizes exercise changes away from FFT boundaries.
            let mut audio = (seen..seen + 1_591).map(original).collect::<Vec<_>>();
            dsp.process(&mut audio, settings).unwrap();
            for frame in audio {
                let expected = seen
                    .checked_sub(Enhancement::LATENCY_FRAMES)
                    .map_or([0.0; 2], original);
                assert_eq!(frame, expected, "frame {seen}");
                seen += 1;
            }
        }
        let mut tail = [[0.0; 2]; Enhancement::LATENCY_FRAMES];
        dsp.process(&mut tail, Settings::default()).unwrap();
        for (i, frame) in tail.into_iter().enumerate() {
            assert_eq!(frame, original(seen - Enhancement::LATENCY_FRAMES + i));
        }
    }

    #[test]
    fn effects_preserve_treble_relative_to_program_level() {
        let frequencies = [
            1_000.0, 8_250.0, 9_375.0, 12_000.0, 15_000.0, 18_000.0, 20_000.0,
        ];
        let mut modes = vec![
            (SpatialMode::Off, Hrtf::Kemar),
            (SpatialMode::Soft, Hrtf::Kemar),
        ];
        if hrtf_available() {
            modes.extend(
                [Hrtf::Kemar, Hrtf::Ku100, Hrtf::Cipic]
                    .map(|profile| (SpatialMode::Immersive, profile)),
            );
        }
        for rate in [44_100, RATE] {
            // Whole periods at both rates. Each input tone has equal amplitude.
            let samples = rate as usize / 25;
            let phase = |frequency, i| TAU * frequency * i as f32 / rate as f32;
            let input: Vec<f32> = (0..samples)
                .map(|i| {
                    frequencies
                        .iter()
                        .enumerate()
                        .map(|(k, &hz)| 0.045 * (phase(hz, i) + k as f32 * 0.75).sin())
                        .sum()
                })
                .collect();
            for &(spatial, hrtf) in &modes {
                for pan in [1.0, -1.0, 0.0] {
                    let dry: Vec<Frame> =
                        input.iter().map(|&sample| [sample, pan * sample]).collect();
                    let mut dsp = Enhancement::new(rate).unwrap();
                    let mut pcm = dry.clone();
                    for comparison in [Comparison::Effects, Comparison::Matched] {
                        let settings = Settings {
                            enhance: true,
                            spatial,
                            hrtf,
                            comparison,
                        };
                        for _ in 0..25 {
                            pcm.copy_from_slice(&dry);
                            dsp.process(&mut pcm, settings).unwrap();
                        }
                        let powers = frequencies.map(|hz| {
                            let mut sin_power = [0.0; 2];
                            let mut cos_power = [0.0; 2];
                            for (index, frame) in pcm.iter().enumerate() {
                                let (sin, cos) = phase(hz, index).sin_cos();
                                for ear in 0..2 {
                                    sin_power[ear] += sin * frame[ear];
                                    cos_power[ear] += cos * frame[ear];
                                }
                            }
                            sin_power
                                .iter()
                                .chain(&cos_power)
                                .map(|value| value * value)
                                .sum::<f32>()
                        });
                        for (index, power) in powers[1..].iter().enumerate() {
                            let db = 10.0 * (power / powers[0]).log10();
                            assert!(
                                db >= -2.0,
                                "{rate} Hz {spatial:?}/{hrtf:?} {comparison:?} pan {pan}: {} Hz {db:.2} dB",
                                frequencies[index + 1]
                            );
                        }
                    }
                }
            }
        }
    }
}
