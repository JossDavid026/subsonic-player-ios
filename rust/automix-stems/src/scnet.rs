use super::{Control, Result};
use automix_core::Frame;
use ort::ep::{CPU, XNNPACK};
use ort::session::{Session, builder::GraphOptimizationLevel};
use ort::value::Tensor;
use realfft::num_complex::Complex32;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};
use std::num::NonZeroUsize;
use std::path::Path;
use std::sync::Arc;

pub const RATE: u32 = 44_100;
pub const CHUNK: usize = 11 * RATE as usize;
pub const OVERLAP: usize = CHUNK / 10;
pub const STEP: usize = CHUNK - OVERLAP;
pub type StemFrame = [f32; 8]; // drums, bass, other, vocals (stereo)

const FFT: usize = 4096;
const HOP: usize = 1024;
const BINS: usize = FFT / 2 + 1;
const TIMES: usize = 476;
const PADDED: usize = (TIMES - 1) * HOP;
const PLANE: usize = BINS * TIMES;
const SCALE: f32 = 1.0 / 64.0;

pub struct Scnet {
    session: Session,
    fft: Spectrogram,
}

impl Scnet {
    pub fn open(model: &Path, threads: NonZeroUsize, control: &Control) -> Result<Self> {
        control.check()?;
        let builder = Session::builder()?
            .with_optimization_level(GraphOptimizationLevel::Level3)?
            .with_intra_threads(threads.get())?
            .with_intra_op_spinning(false)?
            .with_memory_pattern(false)?;
        #[cfg(feature = "benchmark")]
        let builder = {
            let mut builder = builder;
            if control.benchmark.nnapi {
                builder = builder.with_execution_providers([ort::ep::NNAPI::default()
                    .with_disable_cpu(true)
                    .build()
                    .error_on_failure()])?;
            }
            if let Some(profile) = &control.benchmark.profile {
                builder = builder.with_profiling(profile)?;
            }
            builder
        };
        let session = builder
            .with_execution_providers([
                XNNPACK::default()
                    .with_intra_op_num_threads(threads)
                    .build()
                    .error_on_failure(),
                CPU::default().with_arena_allocator(false).build(),
            ])?
            .commit_from_file(model)?;
        if session.inputs().len() != 1
            || session.inputs()[0].name() != "mix_spec"
            || session.outputs().len() != 1
            || session.outputs()[0].name() != "stems_spec"
        {
            return Err("Incompatible SCNet graph interface".into());
        }
        Ok(Self {
            session,
            fft: Spectrogram::new(),
        })
    }

    pub fn separate(
        &mut self,
        frames: &[Frame],
        mean: f32,
        deviation: f32,
        control: &Control,
        mut progress: impl FnMut(f32),
    ) -> Result<Vec<StemFrame>> {
        if control.stopped() {
            return Err(super::Interrupted.into());
        }
        // The model's whole-track standardization is undefined for a constant
        // channel mean. Preserve the input through the residual in that case.
        if deviation < 1e-7 {
            return Ok(vec![[0.0; 8]; frames.len()]);
        }
        let mut input = vec![0.0; PLANE * 4];
        for channel in 0..2 {
            let mut padded = vec![0.0; PADDED];
            for (offset, sample) in padded[..CHUNK].iter_mut().enumerate() {
                *sample = if offset < frames.len() {
                    (frames[offset][channel] - mean) / deviation
                } else if frames.len() > CHUNK / 2 {
                    (frames[reflect(offset as isize, frames.len())][channel] - mean) / deviation
                } else {
                    0.0
                };
            }
            self.fft.encode(
                &padded,
                &mut input[channel * 2 * PLANE..(channel + 1) * 2 * PLANE],
                control,
            )?;
        }
        progress(0.08);
        let tensor = Tensor::from_array(([1, 4, BINS, TIMES], input.into_boxed_slice()))?;
        let output = self
            .session
            .run_with_options(ort::inputs![tensor], &control.run)?;
        progress(0.82);
        let (shape, spectrum) = output[0].try_extract_tensor::<f32>()?;
        if shape[..] != [1, 16, BINS as i64, TIMES as i64] {
            return Err(format!("Unexpected SCNet output shape: {shape:?}").into());
        }
        let mut stems = vec![[0.0; 8]; frames.len()];
        for (channel, complex) in spectrum.chunks_exact(2 * PLANE).enumerate() {
            self.fft
                .decode(complex, &mut stems, channel, deviation, control)?;
            progress(0.82 + (channel + 1) as f32 * 0.02);
        }
        Ok(stems)
    }
}

fn reflect(offset: isize, len: usize) -> usize {
    let edge = len as isize - 1;
    let position = offset.rem_euclid(2 * edge);
    (edge - (edge - position).abs()) as usize
}

struct Spectrogram {
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
    time: Vec<f32>,
    frequency: Vec<Complex32>,
    forward_scratch: Vec<Complex32>,
    inverse_scratch: Vec<Complex32>,
    reconstructed: Vec<f32>,
    scale: Vec<f32>,
}

impl Spectrogram {
    fn new() -> Self {
        let mut planner = RealFftPlanner::new();
        let forward = planner.plan_fft_forward(FFT);
        let inverse = planner.plan_fft_inverse(FFT);
        // A rectangular window contributes one unit of overlap at each sample.
        let scale = (0..CHUNK)
            .map(|index| {
                let center = index + FFT / 2;
                let first = (center + 1).saturating_sub(FFT).div_ceil(HOP);
                let last = (center / HOP).min(TIMES - 1);
                SCALE / (last - first + 1) as f32
            })
            .collect();
        Self {
            time: forward.make_input_vec(),
            frequency: forward.make_output_vec(),
            forward_scratch: forward.make_scratch_vec(),
            inverse_scratch: inverse.make_scratch_vec(),
            forward,
            inverse,
            reconstructed: vec![0.0; PADDED + FFT],
            scale,
        }
    }

    fn encode(&mut self, padded: &[f32], output: &mut [f32], control: &Control) -> Result<()> {
        let (real, imaginary) = output.split_at_mut(PLANE);
        for time in 0..TIMES {
            control.check()?;
            let offset = (time * HOP) as isize - FFT as isize / 2;
            for (index, sample) in self.time.iter_mut().enumerate() {
                *sample = padded[reflect(offset + index as isize, padded.len())];
            }
            self.forward.process_with_scratch(
                &mut self.time,
                &mut self.frequency,
                &mut self.forward_scratch,
            )?;
            for (bin, complex) in self.frequency.iter().enumerate() {
                real[bin * TIMES + time] = complex.re * SCALE;
                imaginary[bin * TIMES + time] = complex.im * SCALE;
            }
        }
        Ok(())
    }

    fn decode(
        &mut self,
        spectrum: &[f32],
        stems: &mut [StemFrame],
        channel: usize,
        deviation: f32,
        control: &Control,
    ) -> Result<()> {
        self.reconstructed.fill(0.0);
        let (real, imaginary) = spectrum.split_at(PLANE);
        for time in 0..TIMES {
            control.check()?;
            for (bin, complex) in self.frequency.iter_mut().enumerate() {
                *complex = Complex32::new(real[bin * TIMES + time], imaginary[bin * TIMES + time]);
            }
            self.frequency[0].im = 0.0;
            self.frequency[BINS - 1].im = 0.0;
            self.inverse.process_with_scratch(
                &mut self.frequency,
                &mut self.time,
                &mut self.inverse_scratch,
            )?;
            let offset = time * HOP;
            for (sum, contribution) in self.reconstructed[offset..offset + FFT]
                .iter_mut()
                .zip(&self.time)
            {
                *sum += contribution;
            }
        }
        for (index, stem) in stems.iter_mut().enumerate() {
            let sample = self.reconstructed[index + FFT / 2] * self.scale[index] * deviation;
            if !sample.is_finite() {
                return Err("SCNet returned non-finite audio".into());
            }
            stem[channel] = sample;
        }
        Ok(())
    }
}
