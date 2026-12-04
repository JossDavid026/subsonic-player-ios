use super::{Control, Result, backend};
use automix_core::Frame;
use backend::{BackendReport, Engine, ProbeProfile};
use ort::ep::{CPU, NNAPI, XNNPACK};
use ort::session::{Session, builder::GraphOptimizationLevel};
use ort::value::Tensor;
use realfft::num_complex::Complex32;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};
use std::num::NonZeroUsize;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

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

pub struct Scnet<'a> {
    model: &'a Path,
    probe_dir: &'a Path,
    threads: NonZeroUsize,
    session: Option<Session>,
    use_xnnpack: bool,
    mode: Mode,
    report: BackendReport,
    fft: Spectrogram,
}

#[derive(Clone, Copy)]
enum Mode {
    Cpu(&'static str),
    Probe,
    Nnapi { reference_time: Duration },
}

impl<'a> Scnet<'a> {
    pub fn new(
        model: &'a Path,
        probe_dir: &'a Path,
        threads: NonZeroUsize,
        control: &Control,
    ) -> Self {
        let mode = if cfg!(target_os = "ios") {
            Mode::Cpu("cpu_only")
        } else if !control.prefer_nnapi.load(Ordering::Acquire) {
            Mode::Cpu("disabled")
        } else if let Err(reason) = backend::nnapi_device() {
            Mode::Cpu(reason)
        } else if let Some(reason) = backend::rejection(model, threads) {
            Mode::Cpu(reason)
        } else {
            Mode::Probe
        };
        Self {
            model,
            probe_dir,
            threads,
            session: None,
            use_xnnpack: !cfg!(target_os = "ios"),
            mode,
            report: BackendReport::cache(),
            fft: Spectrogram::new(),
        }
    }

    pub fn report(&self) -> BackendReport {
        self.report
    }

    pub fn separate(
        &mut self,
        frames: &[Frame],
        mean: f32,
        deviation: f32,
        control: &Control,
        mut progress: impl FnMut(f32),
    ) -> Result<Vec<StemFrame>> {
        control.check()?;
        // The model's whole-track standardization is undefined for a constant
        // channel mean. Preserve the input through the residual in that case.
        if deviation < 1e-7 {
            self.report = BackendReport::new(Engine::None, "constant_audio");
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
        let block = Block {
            tensor: &tensor,
            frames: frames.len(),
            deviation,
            control,
        };

        #[cfg(feature = "benchmark")]
        if let Some(benchmark) = &control.benchmark {
            if self.session.is_none() {
                self.session = Some(open_session(
                    self.model,
                    self.threads,
                    true,
                    benchmark.nnapi,
                    benchmark.profile.as_deref(),
                )?);
            }
            let engine = if benchmark.nnapi {
                Engine::Nnapi
            } else {
                Engine::Xnnpack
            };
            self.report = BackendReport::new(engine, "benchmark");
            return self
                .run(&block, progress)
                .map(|(stems, _)| stems)
                .map_err(|failure| failure.error);
        }

        match self.mode {
            Mode::Cpu(reason) => self
                .run_cpu(&block, reason, progress)
                .map(|(stems, _)| stems),
            Mode::Probe => {
                // An almost silent intro cannot validate audio equivalence on meaningful input.
                if !frames
                    .iter()
                    .flatten()
                    .any(|sample| (sample - mean).abs() > deviation * 0.01)
                {
                    return self
                        .run_cpu(&block, "insufficient_signal", progress)
                        .map(|(stems, _)| stems);
                }
                let stems = self.calibrate(&block)?;
                progress(0.98);
                Ok(stems)
            }
            Mode::Nnapi { reference_time } => {
                let reason = match self.run(&block, |_| {}) {
                    Ok((stems, elapsed)) if elapsed < reference_time => {
                        progress(0.98);
                        return Ok(stems);
                    }
                    Ok(_) => "too_slow",
                    Err(failure) => failure.reason,
                };
                control.check()?;
                self.fallback(reason);
                self.run_cpu(&block, reason, progress)
                    .map(|(stems, _)| stems)
            }
        }
    }

    fn calibrate(&mut self, block: &Block<'_>) -> Result<Vec<StemFrame>> {
        let (reference, reference_time) = self.run_cpu(block, "calibrating", |_| {})?;
        // SCNet's activation buffers are large. Release the baseline session
        // before opening NNAPI and keep only its decoded audio for comparison.
        self.session = None;
        let candidate = self.probe(block, &reference, reference_time);
        block.control.check()?;
        match candidate {
            Ok(stems) => {
                self.mode = Mode::Nnapi { reference_time };
                self.report = BackendReport::new(Engine::Nnapi, "validated");
                Ok(stems)
            }
            Err(reason) => {
                self.fallback(reason);
                self.report = BackendReport::new(self.cpu_engine(), reason);
                Ok(reference)
            }
        }
    }

    fn probe(
        &mut self,
        block: &Block<'_>,
        reference: &[StemFrame],
        reference_time: Duration,
    ) -> std::result::Result<Vec<StemFrame>, &'static str> {
        let profile = ProbeProfile::new(self.probe_dir).map_err(|_| "initialization_failed")?;
        let session = open_session(
            self.model,
            self.threads,
            self.use_xnnpack,
            true,
            Some(&profile.prefix()),
        )
        .map_err(|_| "initialization_failed")?;
        self.session = Some(session);
        let output = self.run(block, |_| {});
        let delegated = profile.delegated(self.session.as_mut().unwrap());
        let (stems, elapsed) = output.map_err(|failure| failure.reason)?;
        if !delegated.map_err(|_| "no_delegation")? {
            return Err("no_delegation");
        }
        if !backend::equivalent(reference, &stems, || block.control.check())
            .map_err(|_| "inference_failed")?
        {
            return Err("output_mismatch");
        }
        if !backend::faster(elapsed, reference_time) {
            return Err("too_slow");
        }
        Ok(stems)
    }

    fn fallback(&mut self, reason: &'static str) {
        self.session = None;
        self.mode = Mode::Cpu(reason);
        backend::reject(self.model, self.threads, reason);
    }

    fn cpu_engine(&self) -> Engine {
        if self.use_xnnpack {
            Engine::Xnnpack
        } else {
            Engine::Cpu
        }
    }

    fn run_cpu(
        &mut self,
        block: &Block<'_>,
        mut reason: &'static str,
        progress: impl FnMut(f32),
    ) -> Result<(Vec<StemFrame>, Duration)> {
        block.control.check()?;
        if self.session.is_none() {
            let session = open_session(self.model, self.threads, self.use_xnnpack, false, None);
            self.session = Some(match session {
                Ok(session) => session,
                Err(_) if self.use_xnnpack => {
                    block.control.check()?;
                    self.use_xnnpack = false;
                    open_session(self.model, self.threads, false, false, None)?
                }
                Err(error) => return Err(error),
            });
        }
        if !self.use_xnnpack && reason == "disabled" {
            reason = "xnnpack_unavailable";
        }
        self.report = BackendReport::new(self.cpu_engine(), reason);
        self.run(block, progress).map_err(|failure| failure.error)
    }

    fn run(
        &mut self,
        block: &Block<'_>,
        mut progress: impl FnMut(f32),
    ) -> std::result::Result<(Vec<StemFrame>, Duration), RunFailure> {
        let failure = |error| RunFailure {
            error,
            reason: "inference_failed",
        };
        let invalid = |error| RunFailure {
            error,
            reason: "output_mismatch",
        };
        block.control.check().map_err(failure)?;
        let session = self.session.as_mut().expect("SCNet session");
        let started = Instant::now();
        let output = session
            .run_with_options(ort::inputs![block.tensor], &block.control.run)
            .map_err(|error| failure(error.into()))?;
        let elapsed = started.elapsed();
        progress(0.82);
        let (shape, spectrum) = output[0]
            .try_extract_tensor::<f32>()
            .map_err(|error| invalid(error.into()))?;
        if shape[..] != [1, 16, BINS as i64, TIMES as i64] {
            return Err(invalid(
                format!("Unexpected SCNet output shape: {shape:?}").into(),
            ));
        }
        let mut stems = vec![[0.0; 8]; block.frames];
        for (channel, complex) in spectrum.chunks_exact(2 * PLANE).enumerate() {
            self.fft
                .decode(complex, &mut stems, channel, block.deviation, block.control)
                .map_err(invalid)?;
            progress(0.82 + (channel + 1) as f32 * 0.02);
        }
        Ok((stems, elapsed))
    }
}

struct Block<'a> {
    tensor: &'a Tensor<f32>,
    frames: usize,
    deviation: f32,
    control: &'a Control,
}

struct RunFailure {
    error: Box<dyn std::error::Error + Send + Sync>,
    reason: &'static str,
}

fn open_session(
    model: &Path,
    threads: NonZeroUsize,
    xnnpack: bool,
    nnapi: bool,
    profile: Option<&Path>,
) -> Result<Session> {
    let mut builder = Session::builder()?
        .with_optimization_level(GraphOptimizationLevel::Level3)?
        .with_intra_threads(threads.get())?
        .with_intra_op_spinning(false)?
        .with_memory_pattern(false)?;
    if nnapi {
        builder = builder.with_execution_providers([NNAPI::default()
            .with_disable_cpu(true)
            .build()
            .error_on_failure()])?;
    }
    if xnnpack {
        builder = builder.with_execution_providers([XNNPACK::default()
            .with_intra_op_num_threads(threads)
            .build()
            .error_on_failure()])?;
    }
    if let Some(profile) = profile {
        builder = builder.with_profiling(profile)?;
    }
    let session = builder
        .with_execution_providers([CPU::default().with_arena_allocator(false).build()])?
        .commit_from_file(model)?;
    if session.inputs().len() != 1
        || session.inputs()[0].name() != "mix_spec"
        || session.outputs().len() != 1
        || session.outputs()[0].name() != "stems_spec"
    {
        return Err("Incompatible SCNet graph interface".into());
    }
    Ok(session)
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
