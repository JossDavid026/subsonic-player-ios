//! SCNet separation and offline remezcla from local, content-addressed audio.

mod backend;
mod mix;
mod scnet;
mod storage;
use automix_codec::Quality;
pub use backend::BackendReport;
pub use mix::{
    StemMix, StemReader, render, render_comparison, render_comparison_source, render_saved,
    render_saved_source, render_with_progress,
};
pub use storage::VocalReader;

use automix_core::{Frame, PcmSource};
use automix_decode::Decoder;
use automix_playback::RateConverter;
use automix_store::Fingerprint;
use ort::session::RunOptions;
use ort::session::run_options::NoSelectedOutputs;
use scnet::{CHUNK, RATE, STEP, Scnet, StemFrame};
use serde::{Deserialize, Serialize};
use std::error::Error;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::num::{NonZeroU32, NonZeroUsize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

pub type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

// Bump when the weights, input normalization or cache layout change.
pub const CACHE_VERSION: &str = "scnet-int8-98228931-v1";
pub const MODEL_FILE: &str = "scnet.int8.onnx";

#[derive(Debug)]
pub struct Interrupted;

impl std::fmt::Display for Interrupted {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Stem processing paused")
    }
}
impl Error for Interrupted {}

pub struct Control {
    cancelled: AtomicBool,
    run: RunOptions<NoSelectedOutputs>,
    prefer_nnapi: AtomicBool,
    #[cfg(feature = "benchmark")]
    benchmark: Option<Benchmark>,
}

#[cfg(feature = "benchmark")]
struct Benchmark {
    nnapi: bool,
    profile: Option<PathBuf>,
}

impl Control {
    pub fn new() -> Result<Self> {
        Ok(Self {
            cancelled: AtomicBool::new(false),
            run: RunOptions::new()?,
            prefer_nnapi: AtomicBool::new(cfg!(target_os = "android")),
            #[cfg(feature = "benchmark")]
            benchmark: None,
        })
    }

    pub fn set_nnapi_preference(&self, prefer_nnapi: bool) {
        self.prefer_nnapi.store(prefer_nnapi, Ordering::Release);
    }

    #[cfg(feature = "benchmark")]
    pub fn with_benchmark(mut self, nnapi: bool, profile: Option<PathBuf>) -> Self {
        self.benchmark = Some(Benchmark { nnapi, profile });
        self
    }

    pub fn stop(&self) {
        self.cancelled.store(true, Ordering::Release);
        let _ = self.run.terminate();
    }

    pub fn stopped(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    fn check(&self) -> Result<()> {
        if self.stopped() {
            Err(Interrupted.into())
        } else {
            Ok(())
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Audio {
    frames: usize,
    mean: f32,
    deviation: f32,
}

fn stage_pcm(
    mut decoder: Decoder,
    directory: &Path,
    control: &Control,
    mut progress: impl FnMut(u64, u64),
) -> Result<Audio> {
    let total = decoder.estimated_frames().map_or(0, |frames| {
        frames.saturating_mul(u64::from(RATE)) / u64::from(decoder.sample_rate().get())
    });
    let rate = NonZeroU32::new(RATE).unwrap();
    let mut converter = (decoder.sample_rate() != rate)
        .then(|| RateConverter::new(decoder.sample_rate(), rate))
        .transpose()?;
    let mut block = [[0.0; 2]; 4096];
    let mut audio = Audio {
        frames: 0,
        mean: 0.0,
        deviation: 0.0,
    };
    let mut sum = 0.0;
    let mut squares = 0.0;
    atomic_write(&directory.join("source.f32"), |writer| {
        loop {
            control.check()?;
            let count = match &mut converter {
                Some(converter) => converter.read_frames(&mut decoder, &mut block)?,
                None => decoder.read_frames(&mut block)?,
            };
            if count == 0 {
                break;
            }
            for &[left, right] in &block[..count] {
                let mono = (f64::from(left) + f64::from(right)) * 0.5;
                sum += mono;
                squares += mono * mono;
            }
            audio.frames += count;
            progress(audio.frames as u64, total);
            writer.write_all(bytemuck::cast_slice(&block[..count]))?;
        }
        Ok(())
    })?;
    if audio.frames == 0 {
        return Err("No PCM frames for separation".into());
    }
    let frames = audio.frames as f64;
    let mean = sum / frames;
    audio.mean = mean as f32;
    audio.deviation = ((squares - sum * mean).max(0.0) / (frames - 1.0).max(1.0)).sqrt() as f32;
    atomic_write(&directory.join("audio.json"), |writer| {
        serde_json::to_writer(writer, &audio)?;
        Ok(())
    })?;
    Ok(audio)
}

fn atomic_write(path: &Path, write: impl FnOnce(&mut BufWriter<File>) -> Result<()>) -> Result<()> {
    let temporary = path.with_extension("part");
    let result = (|| {
        let mut writer =
            BufWriter::new(File::create(&temporary).map_err(stem_io("crear temporal de stems"))?);
        write(&mut writer)?;
        writer.flush()?;
        writer.get_ref().sync_all()?;
        fs::rename(&temporary, path).map_err(stem_io("publicar archivo de stems"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

fn stem_io(operation: &'static str) -> impl FnOnce(io::Error) -> io::Error {
    move |error| io::Error::new(error.kind(), format!("No se pudo {operation}: {error}"))
}

fn chunk_path(directory: &Path, index: usize) -> PathBuf {
    directory.join(format!("chunk-{index}.f32"))
}

fn chunks(frames: usize) -> usize {
    frames.saturating_sub(CHUNK).div_ceil(STEP) + 1
}

fn frame_count(frames: usize, index: usize) -> usize {
    (frames - index * STEP).min(CHUNK)
}

fn read_frames<T: bytemuck::Pod>(reader: &mut impl Read, frames: &mut [T]) -> io::Result<()> {
    reader.read_exact(bytemuck::cast_slice_mut(frames))
}

pub struct Prepared {
    pub hash: String,
    pub seconds: f64,
    pub chunks: usize,
    pub inferred: usize,
    pub backend: BackendReport,
}

pub enum PreparationProgress {
    Verify(u64, u64),
    Decode(u64, u64),
    Encode(u64, u64),
    Separate {
        done: usize,
        total: usize,
        fraction: f32,
    },
}

pub fn prepare(
    source: &Path,
    cache: &Path,
    model: &Path,
    threads: NonZeroUsize,
    control: &Control,
    max_chunks: usize,
    mut progress: impl FnMut(usize, usize),
) -> Result<Prepared> {
    prepare_with_progress(
        source,
        cache,
        model,
        threads,
        control,
        max_chunks,
        |event| {
            if let PreparationProgress::Separate {
                done,
                total,
                fraction: 0.0,
            } = event
            {
                progress(done, total);
            }
        },
    )
}

pub fn prepare_with_progress(
    source: &Path,
    cache: &Path,
    model: &Path,
    threads: NonZeroUsize,
    control: &Control,
    max_chunks: usize,
    progress: impl FnMut(PreparationProgress),
) -> Result<Prepared> {
    prepare_with_quality(
        source, cache, model, threads, control, max_chunks, None, progress,
    )
}

pub fn prepare_with_quality(
    source: &Path,
    cache: &Path,
    model: &Path,
    threads: NonZeroUsize,
    control: &Control,
    max_chunks: usize,
    quality: Option<Quality>,
    mut progress: impl FnMut(PreparationProgress),
) -> Result<Prepared> {
    let mut file = File::open(source).map_err(stem_io("abrir el audio de origen"))?;
    let bytes = file.metadata()?.len();
    progress(PreparationProgress::Verify(0, bytes));
    let hash = Fingerprint::read_progress(&mut file, |done| {
        progress(PreparationProgress::Verify(done, bytes));
        if control.stopped() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        Ok(())
    })?
    .sha256;
    control.check()?;
    let directory = cache.join(&hash);
    fs::create_dir_all(&directory).map_err(stem_io("crear la caché de stems"))?;
    if let Some(existing) = storage::Storage::read(&directory)
        .ok()
        .filter(|stored| stored.complete(&directory))
    {
        let audio = existing.audio();
        let total = chunks(audio.frames);
        progress(PreparationProgress::Separate {
            done: total,
            total,
            fraction: 0.0,
        });
        if let Some(quality) = quality {
            storage::store(
                &directory,
                &audio,
                quality,
                || control.check(),
                |done, total| progress(PreparationProgress::Encode(done, total)),
            )?;
        }
        return Ok(Prepared {
            hash,
            seconds: audio.frames as f64 / f64::from(RATE),
            chunks: total,
            inferred: 0,
            backend: BackendReport::cache(),
        });
    }
    let audio_path = directory.join("audio.json");
    let audio = match read_audio(&directory) {
        Ok(audio) => audio,
        Err(_) => {
            let _ = fs::remove_file(audio_path);
            file.rewind()?;
            let decoder =
                Decoder::from_source(file, source.extension().and_then(|ext| ext.to_str()))?;
            progress(PreparationProgress::Decode(0, 0));
            stage_pcm(decoder, &directory, control, |done, total| {
                progress(PreparationProgress::Decode(done, total));
            })?
        }
    };
    let total = chunks(audio.frames);
    let mut session = None;
    let mut original = BufReader::new(
        File::open(directory.join("source.f32")).map_err(stem_io("abrir el audio intermedio"))?,
    );
    let mut inferred = 0;
    let mut backend = BackendReport::cache();
    progress(PreparationProgress::Separate {
        done: 0,
        total,
        fraction: 0.0,
    });
    for index in 0..total {
        control.check()?;
        let length = frame_count(audio.frames, index);
        let path = chunk_path(&directory, index);
        if fs::metadata(&path).map(|entry| entry.len()).ok()
            != Some((length * size_of::<StemFrame>()) as u64)
        {
            let session = match &mut session {
                Some(session) => session,
                slot @ None => slot.insert(Scnet::new(model, &directory, threads, control)),
            };
            original.seek(SeekFrom::Start((index * STEP * size_of::<Frame>()) as u64))?;
            let mut segment = vec![[0.0; 2]; length];
            read_frames(&mut original, &mut segment)?;
            let stems =
                session.separate(&segment, audio.mean, audio.deviation, control, |fraction| {
                    progress(PreparationProgress::Separate {
                        done: index,
                        total,
                        fraction,
                    });
                })?;
            control.check()?;
            atomic_write(&path, |writer| {
                writer.write_all(bytemuck::cast_slice(&stems))?;
                Ok(())
            })?;
            inferred += 1;
            backend.record(session.report());
        }
        progress(PreparationProgress::Separate {
            done: index + 1,
            total,
            fraction: 0.0,
        });
        if inferred >= max_chunks && index + 1 < total {
            return Err(Interrupted.into());
        }
    }
    drop(original);
    control.check()?;
    if let Some(quality) = quality {
        storage::store(
            &directory,
            &audio,
            quality,
            || control.check(),
            |done, total| progress(PreparationProgress::Encode(done, total)),
        )?;
    }
    Ok(Prepared {
        hash,
        seconds: audio.frames as f64 / f64::from(RATE),
        chunks: total,
        inferred,
        backend: backend.with_reused_blocks(total - inferred),
    })
}

/// Convert an existing cache using its resolved path without rehashing the song.
pub fn convert_storage(
    directory: &Path,
    quality: Quality,
    control: &Control,
    progress: impl FnMut(u64, u64),
) -> Result<()> {
    let audio = match storage::Storage::read(directory)
        .ok()
        .filter(|stored| stored.complete(directory))
    {
        Some(stored) => stored.audio(),
        None => read_audio(directory)?,
    };
    storage::store(directory, &audio, quality, || control.check(), progress)
}

/// Whether the complete separated audio is present, including uncompressed caches.
pub fn is_prepared(directory: &Path) -> bool {
    if let Ok(storage) = storage::Storage::read(directory) {
        if storage.complete(directory) {
            return true;
        }
    }
    read_audio(directory).is_ok_and(|audio| {
        (0..chunks(audio.frames)).all(|index| {
            fs::metadata(chunk_path(directory, index)).is_ok_and(|metadata| {
                metadata.len() == (frame_count(audio.frames, index) * size_of::<StemFrame>()) as u64
            })
        })
    })
}

fn read_audio(directory: &Path) -> Result<Audio> {
    let audio: Audio =
        serde_json::from_reader(BufReader::new(File::open(directory.join("audio.json"))?))?;
    if audio.frames == 0
        || fs::metadata(directory.join("source.f32"))?.len()
            != (audio.frames * size_of::<Frame>()) as u64
    {
        return Err("Incomplete SCNet source cache".into());
    }
    Ok(audio)
}

#[cfg(test)]
mod source_tests {
    use super::*;

    #[test]
    fn missing_source_identifies_failed_operation() -> Result<()> {
        let missing =
            std::env::temp_dir().join(format!("missing-stem-input-{}.wav", std::process::id()));
        let prepared = prepare_with_quality(
            &missing,
            Path::new("unused-cache"),
            Path::new("unused-model"),
            NonZeroUsize::MIN,
            &Control::new()?,
            usize::MAX,
            None,
            |_| {},
        );
        let error = prepared.err().ok_or("A missing file was prepared")?;
        assert_eq!(
            error.downcast_ref::<io::Error>().map(io::Error::kind),
            Some(io::ErrorKind::NotFound)
        );
        assert!(error.to_string().contains("abrir el audio de origen"));
        Ok(())
    }
}
