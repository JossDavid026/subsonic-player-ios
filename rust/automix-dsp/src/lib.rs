//! Allocation-free stereo DSP. All state is owned by the caller.

pub mod enhancement;
#[cfg(not(target_arch = "wasm32"))]
pub mod pitch;

use automix_core::Frame;
use std::f32::consts::{FRAC_PI_2, TAU};
use std::num::NonZeroU32;

/// Returns exact endpoints and equal power (cos² + sin² = 1) in between.
pub fn equal_power(index: u64, frames: u64) -> [f32; 2] {
    if index == 0 {
        return [1.0, 0.0];
    }
    if index >= frames.saturating_sub(1) {
        return [0.0, 1.0];
    }
    let (incoming, outgoing) = (FRAC_PI_2 * (index as f32 / (frames - 1) as f32)).sin_cos();
    [outgoing, incoming]
}

/// Mixes two stereo frames and applies a stereo-linked soft peak limiter.
pub fn mix(outgoing: Frame, incoming: Frame, gains: [f32; 2]) -> Frame {
    limit(std::array::from_fn(|channel| {
        outgoing[channel] * gains[0] + incoming[channel] * gains[1]
    }))
}

const KNEE: f32 = 0.9;
const CEILING: f32 = 0.98;

fn limit(frame: Frame) -> Frame {
    let peak = frame[0].abs().max(frame[1].abs());
    if peak <= KNEE {
        return frame;
    }
    let range = CEILING - KNEE;
    let excess = peak - KNEE;
    let gain = (KNEE + range * (excess / (range + excess))) / peak;
    frame.map(|sample| sample * gain)
}

#[derive(Clone, Copy, Debug, Default)]
pub struct DeckGain {
    pub volume_db: f32,
    pub low_db: f32,
    pub mid_db: f32,
    pub high_db: f32,
}

/// Three complementary bands with one-pole crossovers. A flat EQ reconstructs
/// the input exactly; keep one instance per deck to retain state across buffers.
pub struct DeckEq {
    lowpass: [Frame; 2],
    coefficients: [f32; 2],
    band_gains: [f32; 3],
    volume: f32,
}

impl DeckEq {
    pub fn new(sample_rate: NonZeroU32, gain: DeckGain) -> Self {
        let rate = sample_rate.get() as f32;
        let coefficients =
            [180.0_f32, 3_000.0].map(|hz| 1.0 - (-TAU * hz.min(rate * 0.45) / rate).exp());
        Self {
            lowpass: [[0.0; 2]; 2],
            coefficients,
            band_gains: [gain.low_db, gain.mid_db, gain.high_db].map(linear_gain),
            volume: linear_gain(gain.volume_db),
        }
    }

    pub fn process(&mut self, input: Frame) -> Frame {
        let input = input.map(|sample| {
            if sample.is_finite() {
                sample.clamp(-8.0, 8.0)
            } else {
                0.0
            }
        });
        if self.band_gains == [1.0; 3] {
            return input.map(|sample| sample * self.volume);
        }
        std::array::from_fn(|channel| {
            let sample = input[channel];
            let [low, upper] = std::array::from_fn(|band| {
                let state = &mut self.lowpass[band][channel];
                *state += self.coefficients[band] * (sample - *state);
                *state
            });
            self.volume
                * (low * self.band_gains[0]
                    + (upper - low) * self.band_gains[1]
                    + (sample - upper) * self.band_gains[2])
        })
    }
}

fn linear_gain(db: f32) -> f32 {
    let db = if db.is_finite() {
        db.clamp(-24.0, 24.0)
    } else {
        0.0
    };
    10.0_f32.powf(db / 20.0)
}

/// EQ during a DJ transition. The gain of each bass band changes around the
/// center, with extra midrange attenuation for harmonically clashing mixes.
pub struct DjEq {
    low: [Frame; 2],
    upper: [Frame; 2],
    coefficient: f32,
    upper_coefficient: f32,
}

impl DjEq {
    pub fn new(rate: NonZeroU32) -> Self {
        Self {
            low: [[0.0; 2]; 2],
            upper: [[0.0; 2]; 2],
            coefficient: 1.0 - (-TAU * 180.0 / rate.get() as f32).exp(),
            upper_coefficient: 1.0 - (-TAU * 3_000.0 / rate.get() as f32).exp(),
        }
    }

    pub fn process(
        &mut self,
        outgoing: Frame,
        incoming: Frame,
        elapsed: u64,
        duration: u64,
        swap: bool,
        attenuate_mids: bool,
    ) -> Frame {
        let progress = elapsed as f32 / duration.saturating_sub(1).max(1) as f32;
        let gains = equal_power(elapsed, duration);
        let center = ((progress - 0.35) / 0.30).clamp(0.0, 1.0);
        let center = center * center * (3.0 - 2.0 * center);
        let low_gains = if swap { [1.0 - center, center] } else { gains };
        let frames = [outgoing, incoming];
        let result = std::array::from_fn(|channel| {
            (0..2)
                .map(|deck| {
                    let input = frames[deck][channel];
                    let low = &mut self.low[deck][channel];
                    *low += self.coefficient * (input - *low);
                    let gain = gains[deck];
                    let color = 1.0 - 0.12 * (1.0 - gain);
                    let mut mid_high = (input - *low) * gain * color;
                    if attenuate_mids {
                        let upper = &mut self.upper[deck][channel];
                        *upper += self.upper_coefficient * (input - *upper);
                        mid_high -= (*upper - *low) * gain * 0.65 * (1.0 - gain);
                    }
                    mid_high + *low * low_gains[deck]
                })
                .sum()
        });
        limit(result)
    }
}

/// Only the preloaded overlap is stretched. The remainder of the incoming
/// track continues at its original tempo and exact source position.
#[cfg(not(target_arch = "wasm32"))]
pub fn stretch_overlap(rate: NonZeroU32, input: Vec<Frame>, frames: usize) -> Option<Vec<Frame>> {
    if input.len() == frames {
        return Some(input);
    }
    let mut stretch = signalsmith_stretch::Stretch::preset_default(2, rate.get());
    if input.len() < stretch.input_latency() || frames < 2 * stretch.output_latency() {
        return None;
    }
    let tail_frames = (rate.get() as usize / 50).min(input.len()).min(frames);
    let tail = input[input.len() - tail_frames..].to_vec();
    let interleaved: Vec<f32> = input.into_iter().flatten().collect();
    let mut output = vec![[0.0; 2]; frames];
    if !stretch.exact(&interleaved, output.as_flattened_mut()) {
        return None;
    }
    // Rejoin B's original waveform before continuing at its native speed.
    for (index, (frame, original)) in output[frames - tail_frames..]
        .iter_mut()
        .zip(tail)
        .enumerate()
    {
        let progress = (index + 1) as f32 / tail_frames as f32;
        for channel in 0..2 {
            frame[channel] = frame[channel] * (1.0 - progress) + original[channel] * progress;
        }
    }
    Some(output)
}

#[cfg(target_arch = "wasm32")]
pub fn stretch_overlap(_rate: NonZeroU32, input: Vec<Frame>, frames: usize) -> Option<Vec<Frame>> {
    (input.len() == frames).then_some(input)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_power_is_continuous_at_both_ends() {
        assert_eq!(equal_power(0, 1_000), [1.0, 0.0]);
        assert_eq!(equal_power(999, 1_000), [0.0, 1.0]);
        for index in 0..1_000 {
            let [a, b] = equal_power(index, 1_000);
            assert!((a * a + b * b - 1.0).abs() < 0.000_001);
        }
    }

    #[test]
    fn limiter_preserves_stereo_image_and_leaves_headroom() {
        let [left, right] = mix([1.0, -0.5], [1.0, -0.5], equal_power(1, 3));
        assert!(left > KNEE && left <= CEILING);
        assert_eq!(right, -left / 2.0);
        assert_eq!(mix([0.4, -0.2], [0.0; 2], [1.0, 0.0]), [0.4, -0.2]);
    }

    #[test]
    fn eq_is_flat_by_default_and_can_cut_low_frequencies() {
        let rate = NonZeroU32::new(48_000).unwrap();
        let mut flat = DeckEq::new(rate, DeckGain::default());
        assert_eq!(flat.process([0.37, -0.65]), [0.37, -0.65]);

        let mut cut = DeckEq::new(
            rate,
            DeckGain {
                low_db: -20.0,
                ..DeckGain::default()
            },
        );
        let mut output = [0.0; 2];
        for _ in 0..4_800 {
            output = cut.process([0.5, -0.25]);
        }
        assert!((output[0] - 0.05).abs() < 0.000_01);
        assert!((output[1] + 0.025).abs() < 0.000_01);
    }
}
