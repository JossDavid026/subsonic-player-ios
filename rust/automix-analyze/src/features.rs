use automix_core::Frame;
use rustfft::{Fft, FftPlanner, num_complex::Complex32};
use std::sync::Arc;

pub(super) const WINDOW_SECS: f32 = 0.1;
const MAJOR: [f32; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR: [f32; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
const NAMES: [&str; 12] = [
    "C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B",
];
const MAJOR_CAMELOT: [u8; 12] = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const MINOR_CAMELOT: [u8; 12] = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

#[derive(Default)]
pub(super) struct Features {
    pub rms: f32,
    pub vocal: f32,
    pub bass: f32,
}

pub(super) struct FeatureReader {
    fft: Arc<dyn Fft<f32>>,
    spectral: Vec<Complex32>,
    scratch: Vec<Complex32>,
    hann: Vec<f32>,
    powers: Vec<f32>,
    chroma: [f32; 12],
    sample_rate: u32,
    window_frames: usize,
    used: usize,
    power: f64,
    center_power: f64,
    windows: Vec<Features>,
}

impl FeatureReader {
    pub fn new(sample_rate: u32) -> Self {
        let window_frames = (sample_rate / 10).max(16) as usize;
        let fft_size = window_frames.next_power_of_two();
        let fft = FftPlanner::new().plan_fft_forward(fft_size);
        Self {
            scratch: vec![Complex32::default(); fft.get_inplace_scratch_len()],
            spectral: vec![Complex32::default(); fft_size],
            powers: vec![0.0; fft_size / 2],
            fft,
            hann: (0..window_frames)
                .map(|i| {
                    0.5 - 0.5
                        * (std::f32::consts::TAU * i as f32 / (window_frames - 1) as f32).cos()
                })
                .collect(),
            chroma: [0.0; 12],
            sample_rate,
            window_frames,
            used: 0,
            power: 0.0,
            center_power: 0.0,
            windows: Vec::new(),
        }
    }

    pub fn push(&mut self, frame: Frame) {
        let center = (frame[0] + frame[1]) * 0.5;
        self.power += f64::from(frame[0] * frame[0] + frame[1] * frame[1]) * 0.5;
        self.center_power += f64::from(center * center);
        self.spectral[self.used] = Complex32::new(center * self.hann[self.used], 0.0);
        self.used += 1;
        if self.used == self.window_frames {
            self.measure();
        }
    }

    pub fn chroma(&self) -> &[f32; 12] {
        &self.chroma
    }

    pub fn finish(mut self) -> Vec<Features> {
        if self.used != 0 {
            self.measure();
        }
        self.windows
    }

    fn measure(&mut self) {
        let rms = (self.power / self.used as f64).sqrt() as f32;
        let mut vocal = 0.0;
        let mut bass = 0.0;
        if rms > 0.0001 && self.center_power > 1e-10 {
            self.spectral[self.used..].fill(Complex32::default());
            self.fft
                .process_with_scratch(&mut self.spectral, &mut self.scratch);
            let hz = self.sample_rate as f32 / self.spectral.len() as f32;
            let mut total = 0.0;
            for (bin, power) in self.powers.iter_mut().enumerate().skip(1) {
                let frequency = bin as f32 * hz;
                *power = self.spectral[bin].norm_sqr();
                total += *power;
                if (30.0..180.0).contains(&frequency) {
                    bass += *power;
                }
                if (250.0..4000.0).contains(&frequency) {
                    vocal += *power;
                }
            }
            if total > 0.0 {
                bass /= total;
                // Sustained center-band energy is a proxy for vocal activity.
                let center = (self.center_power / self.power) as f32;
                vocal = (vocal / total - 0.15).max(0.0) * center * 1.35;
                self.collect_chroma(hz, total);
            }
        }
        self.windows.push(Features { rms, vocal, bass });
        self.used = 0;
        self.power = 0.0;
        self.center_power = 0.0;
    }

    fn collect_chroma(&mut self, hz: f32, total: f32) {
        let last = ((2500.0 / hz) as usize).min(self.powers.len() - 2);
        for bin in ((65.0 / hz).ceil() as usize).max(2)..=last {
            let [left, peak, right] =
                [self.powers[bin - 1], self.powers[bin], self.powers[bin + 1]];
            if peak <= left || peak <= right || peak < total * 0.001 {
                continue;
            }
            let (left, peak_log, right) = (left.max(1e-20).ln(), peak.ln(), right.max(1e-20).ln());
            let correction =
                (0.5 * (left - right) / (left - 2.0 * peak_log + right)).clamp(-0.5, 0.5);
            let midi =
                (69.0 + 12.0 * (((bin as f32 + correction) * hz) / 440.0).log2()).round() as i32;
            self.chroma[midi.rem_euclid(12) as usize] += (peak / total).sqrt();
        }
    }
}

pub(super) fn estimate_key(chroma: &[f32; 12]) -> (Option<String>, Option<String>, f32) {
    let active = chroma
        .iter()
        .filter(|&&pitch| pitch > chroma.iter().copied().fold(0.0, f32::max) * 0.12)
        .count();
    if active < 3 {
        return (None, None, 0.0);
    }
    let mut scores = Vec::with_capacity(24);
    for (minor, profile) in [(true, MINOR), (false, MAJOR)] {
        for root in 0..12 {
            let rotated: [f32; 12] = std::array::from_fn(|pitch| chroma[(root + pitch) % 12]);
            let centered = |notes: [f32; 12]| {
                let mean = notes.iter().sum::<f32>() / 12.0;
                notes.map(|note| note - mean)
            };
            let a = centered(rotated);
            let b = centered(profile);
            let norm = |notes: [f32; 12]| notes.iter().map(|note| note * note).sum::<f32>().sqrt();
            let score =
                a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>() / (norm(a) * norm(b)).max(0.0001);
            scores.push((score, root, minor));
        }
    }
    scores.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (correlation, root, minor) = scores[0];
    let confidence = (correlation * 0.80 + (correlation - scores[1].0) * 0.80).clamp(0.0, 1.0);
    let (label, wheel, mode) = if minor {
        ("menor", MINOR_CAMELOT, 'A')
    } else {
        ("mayor", MAJOR_CAMELOT, 'B')
    };
    (
        Some(format!("{} {label}", NAMES[root])),
        Some(format!("{}{mode}", wheel[root])),
        confidence,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_major_and_minor_profiles_including_camelot_wrap() {
        for (profile, root, expected) in [(MAJOR, 4, "12B"), (MINOR, 1, "12A"), (MAJOR, 11, "1B")] {
            let chroma = std::array::from_fn(|pitch| profile[(pitch + 12 - root) % 12]);
            let (_, result, confidence) = estimate_key(&chroma);
            assert_eq!(result.as_deref(), Some(expected));
            assert!(confidence >= 0.55);
        }
        assert_eq!(estimate_key(&[0.0; 12]), (None, None, 0.0));
    }
}
