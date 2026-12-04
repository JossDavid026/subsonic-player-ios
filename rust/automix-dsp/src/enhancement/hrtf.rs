use super::{Hrtf, ProcessingError, spectral::HOP};
use automix_core::Frame;
use fft_convolver::FFTConvolver;
use std::f32::consts::{PI, TAU};

const SPEAKERS: usize = 5;
const TAPS: usize = 256;
const RATE: u32 = 48_000;
const SCENE_GAIN: f32 = 0.30;
const SCENE_ROLLOFF_HZ: f32 = 2_200.0;
const KEMAR: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/kemar"));
const KU100: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/ku100"));
const CIPIC: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/cipic"));

pub(super) fn available() -> bool {
    !KEMAR.is_empty() && !KU100.is_empty() && !CIPIC.is_empty()
}

pub(super) struct Scene {
    filters: Vec<FFTConvolver<f32>>,
    bass: Frame,
    bass_coefficient: f32,
    scene_delta: [Frame; 2],
    scene_coefficient: f32,
}

impl Scene {
    pub(super) fn new(rate: u32, profile: Hrtf) -> Result<Self, ProcessingError> {
        let bank = match profile {
            Hrtf::Kemar => KEMAR,
            Hrtf::Ku100 => KU100,
            Hrtf::Cipic => CIPIC,
        };
        Self::from_bank(rate, bank)
    }

    fn from_bank(rate: u32, bank: &[u8]) -> Result<Self, ProcessingError> {
        if bank.len() != SPEAKERS * 2 * TAPS * 4 {
            return Err(ProcessingError::UnavailableHrtf);
        }
        let mut filters = Vec::with_capacity(SPEAKERS * 2);
        for response in bank.chunks_exact(TAPS * 4) {
            let impulse: [f32; TAPS] = std::array::from_fn(|i| {
                f32::from_le_bytes(response[i * 4..i * 4 + 4].try_into().unwrap())
            });
            if !impulse.iter().all(|sample| sample.is_finite())
                || impulse.iter().map(|sample| sample.abs()).sum::<f32>() <= 1e-6
            {
                return Err(ProcessingError::UnavailableHrtf);
            }
            let mut filter = FFTConvolver::default();
            let resampled = resample(&impulse, rate);
            filter
                .init(HOP, &resampled)
                .map_err(|_| ProcessingError::UnavailableHrtf)?;
            filters.push(filter);
        }
        Ok(Self {
            filters,
            bass: [0.0; 2],
            bass_coefficient: 1.0 - (-TAU * 136.0 / rate as f32).exp(),
            scene_delta: [[0.0; 2]; 2],
            scene_coefficient: 1.0 - (-TAU * SCENE_ROLLOFF_HZ / rate as f32).exp(),
        })
    }

    pub(super) fn process(&mut self, block: &mut [Frame; HOP]) -> Result<(), ProcessingError> {
        let mut signals = [[0.0; HOP]; SPEAKERS];
        let mut spatial_input = [[0.0; 2]; HOP];
        for (index, &frame) in block.iter().enumerate() {
            for (bass, sample) in self.bass.iter_mut().zip(frame) {
                *bass += self.bass_coefficient * (sample - *bass);
            }
            let [left, right] = std::array::from_fn(|ear| frame[ear] - self.bass[ear]);
            let mid = (left + right) * 0.5;
            let side = (left - right) * 0.5;
            signals[0][index] = 0.56 * mid + 0.95 * side;
            signals[1][index] = 0.56 * mid - 0.95 * side;
            signals[2][index] = 0.30 * side;
            signals[3][index] = -0.30 * side;
            signals[4][index] = 0.36 * mid;
            spatial_input[index] = [left, right];
        }
        let mut binaural = [[0.0; 2]; HOP];
        let mut response = [0.0; HOP];
        for (speaker, signal) in signals.iter().enumerate() {
            for ear in 0..2 {
                self.filters[speaker * 2 + ear]
                    .process(signal, &mut response)
                    .map_err(|_| ProcessingError::InvalidAudio)?;
                for (frame, sample) in binaural.iter_mut().zip(response) {
                    frame[ear] += sample;
                }
            }
        }
        // Blend only a band-limited difference into the direct signal. This
        // retains the ear cues in the scene and lets the direct treble dominate
        // where the measured responses have deep notches or opposing phase.
        let [first, second] = &mut self.scene_delta;
        for ((frame, original), rendered) in block.iter_mut().zip(spatial_input).zip(binaural) {
            for ear in 0..2 {
                let delta = rendered[ear] - original[ear];
                first[ear] += self.scene_coefficient * (delta - first[ear]);
                second[ear] += self.scene_coefficient * (first[ear] - second[ear]);
                frame[ear] += SCENE_GAIN * second[ear];
            }
        }
        Ok(())
    }
}

fn resample(impulse: &[f32; TAPS], rate: u32) -> Vec<f32> {
    if rate == RATE {
        return impulse.to_vec();
    }
    let ratio = rate as f32 / RATE as f32;
    let cutoff = ratio.min(1.0);
    let length = (TAPS as f32 * ratio).ceil() as usize;
    (0..length)
        .map(|i| {
            let position = i as f32 / ratio;
            let center = position.floor() as i32;
            ((center - 12).max(0)..=(center + 12).min(TAPS as i32 - 1))
                .map(|index| {
                    let distance = position - index as f32;
                    let angle = PI * distance * cutoff;
                    let sinc = if angle.abs() < 1e-5 {
                        1.0
                    } else {
                        angle.sin() / angle
                    };
                    let window = 0.5 + 0.5 * (PI * distance / 13.0).cos();
                    impulse[index as usize] * sinc * window * cutoff / ratio
                })
                .sum()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measured_bank_interface_preserves_ear_order_and_arrival_times() {
        let fixture = |shifted_speaker| {
            let mut bank = Vec::new();
            for speaker in 0..SPEAKERS {
                for ear in 0..2 {
                    let arrival = 10 + speaker * 13 + ear * 3;
                    let shift = usize::from(shifted_speaker == Some(speaker));
                    for tap in 0..TAPS {
                        let value: f32 = if tap == arrival + shift { 0.7 } else { 0.0 };
                        bank.extend_from_slice(&value.to_le_bytes());
                    }
                }
            }
            bank
        };
        let render = |rate, shifted_speaker| {
            let mut scene = Scene::from_bank(rate, &fixture(shifted_speaker)).unwrap();
            let mut block = [[0.0; 2]; HOP];
            block[0] = [0.4, 0.0];
            scene.process(&mut block).unwrap();
            block
        };
        let reference = render(RATE, None);
        for speaker in 0..SPEAKERS {
            let shifted = render(RATE, Some(speaker));
            for ear in 0..2 {
                let first_difference = reference
                    .iter()
                    .zip(shifted)
                    .position(|(a, b)| (a[ear] - b[ear]).abs() > 1e-6);
                assert_eq!(first_difference, Some(10 + speaker * 13 + ear * 3));
            }
        }
        assert!(
            render(44_100, None)
                .iter()
                .flatten()
                .all(|value| value.is_finite())
        );
    }
}
