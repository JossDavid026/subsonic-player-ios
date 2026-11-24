use crate::{BLOCK, Result};
use automix_core::Frame;
use std::f32::consts::PI;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};

const TAPS: usize = 32;
const MAX_TRUE_PEAK: f32 = 0.891_250_9; // -1 dB relative to full scale.
const PCM_MAX: f32 = i16::MAX as f32;
const FRAME_BYTES: usize = 2 * size_of::<i16>();

pub(crate) struct Meter {
    coefficients: [[f32; TAPS]; 3],
    history: [Frame; 2 * TAPS],
    cursor: usize,
    sample_peak: f32,
    true_peak: f32,
    energy: f64,
    frames: u64,
}

pub(crate) struct Levels {
    pub(crate) peak: f32,
    pub(crate) true_peak: f32,
    pub(crate) rms: f32,
}

impl Meter {
    pub(crate) fn new() -> Self {
        // Estimate the continuous peak at quarter-sample intervals with a
        // Blackman-windowed sinc. DC-normalized phases avoid a gain bias. This
        // finite approximation provides headroom, rather than certification.
        let coefficients = std::array::from_fn(|phase| {
            let center = (TAPS / 2 - 1) as f32 + (phase + 1) as f32 / 4.0;
            let kernel: [f32; TAPS] = std::array::from_fn(|tap| {
                let x = PI * (tap as f32 - center);
                let offset = x / (TAPS as f32 / 2.0);
                let window = 0.42 + 0.50 * offset.cos() + 0.08 * (2.0 * offset).cos();
                window * x.sin() / x
            });
            let sum = kernel.iter().sum::<f32>();
            kernel.map(|coefficient| coefficient / sum)
        });
        Self {
            coefficients,
            history: [[0.0; 2]; 2 * TAPS],
            cursor: 0,
            sample_peak: 0.0,
            true_peak: 0.0,
            energy: 0.0,
            frames: 0,
        }
    }

    pub(crate) fn push(&mut self, pcm: [i16; 2]) {
        let frame = pcm.map(|sample| f32::from(sample) / PCM_MAX);
        self.sample_peak = self.sample_peak.max(frame[0].abs()).max(frame[1].abs());
        self.energy += frame
            .into_iter()
            .map(|sample| f64::from(sample).powi(2))
            .sum::<f64>();
        self.frames += 1;
        self.interpolate(frame);
    }

    fn interpolate(&mut self, frame: Frame) {
        self.history[self.cursor] = frame;
        self.history[self.cursor + TAPS] = frame;
        self.cursor = (self.cursor + 1) % TAPS;
        let window = &self.history[self.cursor..self.cursor + TAPS];
        for coefficients in &self.coefficients {
            let mut peak = [0.0_f32; 2];
            for (&coefficient, &[left, right]) in coefficients.iter().zip(window) {
                peak[0] += coefficient * left;
                peak[1] += coefficient * right;
            }
            self.true_peak = self.true_peak.max(peak[0].abs()).max(peak[1].abs());
        }
    }

    pub(crate) fn finish(mut self) -> Levels {
        // Drain the FIR delay against silence, including the last transition.
        for _ in 0..TAPS / 2 {
            self.interpolate([0.0; 2]);
        }
        Levels {
            peak: self.sample_peak,
            true_peak: self.true_peak.max(self.sample_peak),
            rms: (self.energy / (self.frames * 2).max(1) as f64).sqrt() as f32,
        }
    }
}

pub(crate) fn preserve_headroom(
    mut wav: &File,
    frames: usize,
    levels: Levels,
    mut progress: impl FnMut(usize) -> Result<()>,
) -> Result<(Levels, f32)> {
    if levels.true_peak <= MAX_TRUE_PEAK {
        return Ok((levels, 0.0));
    }
    // The extra four LSBs cover quantization during the attenuation pass,
    // including the sum of absolute coefficients in any interpolated phase.
    let gain = (MAX_TRUE_PEAK - 4.0 / PCM_MAX) / levels.true_peak;
    let mut meter = Meter::new();
    let mut buffer = [0_u8; BLOCK * FRAME_BYTES];
    // The WAV writer emits the interleaved PCM as its final RIFF chunk.
    let data = wav
        .metadata()?
        .len()
        .checked_sub((frames as u64) * FRAME_BYTES as u64)
        .ok_or("El WAV no contiene todas las muestras")?;
    wav.seek(SeekFrom::Start(data))?;
    for start in (0..frames).step_by(BLOCK) {
        let end = (start + BLOCK).min(frames);
        let bytes = &mut buffer[..(end - start) * FRAME_BYTES];
        wav.read_exact(bytes)?;
        for frame in bytes.chunks_exact_mut(FRAME_BYTES) {
            let reduce = |sample| (f32::from(i16::from_le_bytes(sample)) * gain).round() as i16;
            let left = reduce([frame[0], frame[1]]);
            let right = reduce([frame[2], frame[3]]);
            frame[..2].copy_from_slice(&left.to_le_bytes());
            frame[2..].copy_from_slice(&right.to_le_bytes());
            meter.push([left, right]);
        }
        wav.seek_relative(-(bytes.len() as i64))?;
        wav.write_all(bytes)?;
        progress(end)?;
    }
    let adjusted = meter.finish();
    if adjusted.true_peak > MAX_TRUE_PEAK {
        return Err("El pico de la mezcla supera el margen de salida".into());
    }
    Ok((adjusted, 20.0 * gain.log10()))
}
