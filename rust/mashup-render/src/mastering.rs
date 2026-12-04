use crate::{BLOCK, RATE, Result};
use automix_core::Frame;
use hound::{SampleFormat, WavSpec, WavWriter};
use std::f32::consts::PI;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom};

const TAPS: usize = 32;
const MAX_TRUE_PEAK: f32 = 0.891_250_9; // -1 dB relative to full scale.
const PCM_MAX: f32 = i16::MAX as f32;
const MIX_FRAME_BYTES: usize = size_of::<Frame>();
const WAV_FRAME_BYTES: u64 = 2 * size_of::<i16>() as u64;
const WAV_HEADER_BYTES: u64 = 44;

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

    pub(crate) fn push(&mut self, frame: Frame) {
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

pub(crate) fn write_master(
    mut file: &File,
    mut source: impl Read,
    frames: usize,
    levels: Levels,
    mut progress: impl FnMut(usize) -> Result<()>,
) -> Result<(Levels, f32)> {
    // The extra four LSBs cover quantization, including the interpolation kernel.
    let headroom = MAX_TRUE_PEAK - 4.0 / PCM_MAX;
    let gain = if levels.true_peak > headroom {
        headroom / levels.true_peak
    } else {
        1.0
    };
    let mut meter = Meter::new();
    let mut buffer = [0_u8; BLOCK * MIX_FRAME_BYTES];
    file.seek(SeekFrom::Start(0))?;
    let mut wav = WavWriter::new(
        BufWriter::new(file),
        WavSpec {
            channels: 2,
            sample_rate: RATE.get(),
            bits_per_sample: 16,
            sample_format: SampleFormat::Int,
        },
    )?;
    // Read each float block before writing the smaller PCM block to the same file.
    for start in (0..frames).step_by(BLOCK) {
        let end = (start + BLOCK).min(frames);
        let bytes = &mut buffer[..(end - start) * MIX_FRAME_BYTES];
        source.read_exact(bytes)?;
        let mut samples = wav.get_i16_writer((2 * (end - start)) as u32);
        for frame in bytes.chunks_exact(MIX_FRAME_BYTES) {
            let decode =
                |index: usize| f32::from_le_bytes(frame[index..index + 4].try_into().unwrap());
            let pcm = [decode(0), decode(4)].map(|sample| (sample * gain * PCM_MAX).round() as i16);
            for sample in pcm {
                samples.write_sample(sample);
            }
            meter.push(pcm.map(|sample| f32::from(sample) / PCM_MAX));
        }
        samples.flush()?;
        if end < frames {
            progress(end)?;
        }
    }
    wav.finalize()?;
    file.set_len(WAV_HEADER_BYTES + frames as u64 * WAV_FRAME_BYTES)?;
    let adjusted = meter.finish();
    if adjusted.true_peak > MAX_TRUE_PEAK {
        return Err("El pico de la mezcla supera el margen de salida".into());
    }
    Ok((adjusted, 20.0 * gain.log10()))
}
