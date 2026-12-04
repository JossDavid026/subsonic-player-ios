#[path = "whisper/inference.rs"]
mod inference;

use automix_core::{Frame, PcmSource};
use automix_decode::{DecodeError, Decoder};
use automix_playback::RateConverter;
use automix_stems::VocalReader;
use automix_store::Fingerprint;
use automix_store::voice::{VoiceJob, VoiceKey, VoiceState, VoiceStore, VoiceWindow};
use inference::{Model, ModelBytes, Observation};
use serde::Serialize;
use std::collections::BTreeMap;
use std::io;
use std::num::NonZeroU32;
use std::path::Path;
use std::sync::Mutex;

use super::voice_evidence::{Result, VerifiedAudio};
const RATE: NonZeroU32 = NonZeroU32::new(16_000).unwrap();
const CORE: u64 = 20 * RATE.get() as u64;
const OVERLAP: u64 = 3 * RATE.get() as u64;
const ENGINE: &str = "whisper.cpp/1.9.5/d1be6fde";
const OBSERVATION_VERSION: u32 = 1;
const MODEL_SHA: &str = "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7";
const MODEL_BYTES: u64 = 32_152_673;
static TRANSCRIPTION: Mutex<()> = Mutex::new(());

pub(super) trait Control {
    fn should_abort(&self) -> bool;
    fn progress(&self, percent: i32);
    fn confirm(&self) -> bool;
}

fn check(control: &dyn Control) -> io::Result<()> {
    if control.should_abort() {
        return Err(io::ErrorKind::Interrupted.into());
    }
    Ok(())
}

pub(super) fn read_evidence(
    database: &Path,
    scope: &str,
    audio: &Path,
    fingerprint: &str,
) -> Result<Option<String>> {
    if !database.try_exists()? {
        return Ok(None);
    }
    let source = VerifiedAudio::open(audio, fingerprint, || Ok(()))?;
    let database = VoiceStore::open_read_only(database)?;
    let evidence = read_cached(&database, scope, &source.fingerprint)?;
    source.verify()?;
    Ok(evidence)
}

pub(super) fn read_cached(
    database: &VoiceStore,
    scope: &str,
    fingerprint: &Fingerprint,
) -> Result<Option<String>> {
    database
        .best(&voice_key(scope, fingerprint))?
        .map(|job| result_json(database, fingerprint, job))
        .transpose()
}

pub(super) fn transcribe(
    database: &Path,
    scope: &str,
    audio: &Path,
    fingerprint: &str,
    stem_directory: Option<&Path>,
    model: &Path,
    control: &dyn Control,
) -> Result<String> {
    let _active = TRANSCRIPTION
        .try_lock()
        .map_err(|_| "Whisper ya está analizando otra pista")?;
    check(control)?;
    control.progress(0);
    let source = VerifiedAudio::open(audio, fingerprint, || check(control))?;
    control.progress(3);
    let (pcm, reader) = PcmInput::open(&source, stem_directory)?;
    let mut database = VoiceStore::open(database)?;
    let mut job = database.begin(&voice_key(scope, &source.fingerprint), &reader)?;
    if job.state != VoiceState::Ready {
        if let Err(error) = analyze(&mut database, job.id, &source, pcm, model, control) {
            let interrupted = error
                .downcast_ref::<io::Error>()
                .is_some_and(|cause| cause.kind() == io::ErrorKind::Interrupted);
            let _ = database.set_state(
                job.id,
                if interrupted {
                    VoiceState::Cancelled
                } else {
                    VoiceState::Error
                },
            );
            return Err(error);
        }
        job.state = VoiceState::Ready;
    }
    source.verify()?;
    check(control)?;
    let evidence = result_json(&database, &source.fingerprint, job)?;
    control.progress(100);
    Ok(evidence)
}

fn voice_key<'a>(scope: &'a str, file: &'a Fingerprint) -> VoiceKey<'a> {
    VoiceKey {
        scope,
        file,
        revision: OBSERVATION_VERSION,
        engine: ENGINE,
        model: MODEL_SHA,
    }
}

fn analyze(
    database: &mut VoiceStore,
    job: i64,
    source: &VerifiedAudio<'_>,
    pcm: PcmInput,
    model_path: &Path,
    control: &dyn Control,
) -> Result<()> {
    let mut start = database.windows(job)?.last().map_or(0, |window| window.end);
    let mut model_bytes = Some(ModelBytes::verify(model_path, control)?);
    let mut pcm = WindowedPcm::new(pcm, start, control)?;
    let mut model = None;
    loop {
        let context_start = start.saturating_sub(OVERLAP);
        pcm.until(context_start, start + CORE + OVERLAP, control)?;
        let actual_end = pcm.start + pcm.samples.len() as u64;
        let end = (start + CORE).min(actual_end);
        source.verify()?;
        if control.confirm() {
            return Err(io::Error::from(io::ErrorKind::Interrupted).into());
        }
        if end <= start {
            // EOF exactly at the end of a preceding checkpoint, or sub-sample audio.
            if !pcm.at_end || start == 0 {
                return Err("No hay muestras de audio para Whisper".into());
            }
            database.set_state(job, VoiceState::Ready)?;
            return Ok(());
        }
        let estimated = pcm.input.estimated_samples.unwrap_or(end + CORE).max(end);
        let report = |percent: i32| {
            let position = start + ((end - start) * percent.clamp(0, 100) as u64 / 100);
            control.progress((5 + 94 * position / estimated) as i32);
        };
        report(0);
        let (language, observations) = if pcm.silent() {
            (None, Vec::new())
        } else {
            if model.is_none() {
                model = Some(Model::load(
                    model_bytes.take().expect("verified model"),
                    control,
                )?);
            }
            model
                .as_mut()
                .unwrap()
                .infer(&pcm.samples, pcm.start, start, end, control, &report)?
        };
        source.verify()?;
        if control.confirm() {
            return Err(io::Error::from(io::ErrorKind::Interrupted).into());
        }
        let ready = pcm.at_end && end == actual_end;
        database.append(
            job,
            &VoiceWindow {
                start,
                end,
                language,
                observations: serde_json::to_string(&observations)?,
            },
            ready,
        )?;
        if ready {
            return Ok(());
        }
        start = end;
    }
}

struct PcmInput {
    source: Box<dyn PcmSource<Error = DecodeError>>,
    resampler: Option<RateConverter>,
    estimated_samples: Option<u64>,
}

impl PcmInput {
    fn open(audio: &VerifiedAudio<'_>, stem_directory: Option<&Path>) -> Result<(Self, String)> {
        if let Some(directory) = stem_directory.filter(|directory| {
            directory.file_name().and_then(|name| name.to_str()) == Some(&audio.fingerprint.sha256)
        }) && let Ok(vocal) = VocalReader::open(directory)
        {
            let generation = directory
                .parent()
                .and_then(Path::file_name)
                .and_then(|name| name.to_str())
                .unwrap_or("scnet");
            let reader = format!("vocal/v1/{generation}/{}", vocal.cache_format());
            let frames = vocal.frame_count() as u64;
            return Ok((Self::new(vocal, Some(frames))?, reader));
        }
        let decoder = Decoder::from_source(
            audio.file.try_clone()?,
            audio.path.extension().and_then(|ext| ext.to_str()),
        )?;
        let frame_count = decoder.estimated_frames();
        Ok((
            Self::new(decoder, frame_count)?,
            "original/symphonia-0.6.1/rubato-5.1.0/v1".into(),
        ))
    }

    fn new(
        source: impl PcmSource<Error = DecodeError> + 'static,
        frames: Option<u64>,
    ) -> Result<Self> {
        let rate = source.sample_rate();
        Ok(Self {
            source: Box::new(source),
            resampler: (rate != RATE)
                .then(|| RateConverter::new(rate, RATE))
                .transpose()?,
            estimated_samples: frames
                .map(|frames| frames.saturating_mul(u64::from(RATE.get())) / u64::from(rate.get())),
        })
    }

    fn read(&mut self, output: &mut [Frame]) -> Result<usize> {
        Ok(match &mut self.resampler {
            Some(converter) => converter.read_frames(self.source.as_mut(), output)?,
            None => self.source.read_frames(output)?,
        })
    }
}

struct WindowedPcm {
    input: PcmInput,
    start: u64,
    samples: Vec<f32>,
    at_end: bool,
}

impl WindowedPcm {
    fn new(mut input: PcmInput, resume: u64, control: &dyn Control) -> Result<Self> {
        let start = resume.saturating_sub(OVERLAP);
        let mut remaining = start;
        let mut scratch = [[0.0, 0.0]; 4096];
        // Decode up to the checkpoint on the same gapless clock used to publish it.
        while remaining > 0 {
            check(control)?;
            let count = remaining.min(scratch.len() as u64) as usize;
            let read = input.read(&mut scratch[..count])?;
            if read == 0 {
                return Err("El audio terminó antes de la cobertura guardada".into());
            }
            remaining -= read as u64;
        }
        Ok(Self {
            input,
            start,
            samples: Vec::with_capacity((CORE + 2 * OVERLAP) as usize),
            at_end: false,
        })
    }

    fn until(&mut self, start: u64, end: u64, control: &dyn Control) -> Result<()> {
        self.samples.drain(..(start - self.start) as usize);
        self.start = start;
        let mut scratch = [[0.0, 0.0]; 4096];
        while !self.at_end && self.start + (self.samples.len() as u64) < end {
            check(control)?;
            let count =
                (end - self.start - self.samples.len() as u64).min(scratch.len() as u64) as usize;
            let read = self.input.read(&mut scratch[..count])?;
            self.at_end = read == 0;
            self.samples
                .extend(scratch[..read].iter().map(|[left, right]| {
                    let mono = (*left + *right) * 0.5;
                    if mono.is_finite() {
                        mono.clamp(-1.0, 1.0)
                    } else {
                        0.0
                    }
                }));
        }
        Ok(())
    }

    fn silent(&self) -> bool {
        self.samples.len() < RATE.get() as usize / 10
            || self
                .samples
                .iter()
                .map(|sample| sample * sample)
                .sum::<f32>()
                < 1.0e-10 * self.samples.len() as f32
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Span {
    start_seconds: f64,
    end_seconds: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Evidence<'a> {
    source: &'static str,
    language: Option<String>,
    state: &'static str,
    coverage: Vec<Span>,
    observations: Vec<Observation>,
    fingerprint: &'a str,
    revision: String,
    engine: &'static str,
    model: &'static str,
    reader: String,
}

fn seconds(samples: u64) -> f64 {
    samples as f64 / f64::from(RATE.get())
}

fn result_json(database: &VoiceStore, fingerprint: &Fingerprint, job: VoiceJob) -> Result<String> {
    let mut coverage = Vec::new();
    let mut observations: Vec<Observation> = Vec::new();
    let mut languages = BTreeMap::<String, u64>::new();
    for window in database.windows(job.id)? {
        coverage.push(Span {
            start_seconds: seconds(window.start),
            end_seconds: seconds(window.end),
        });
        let notes: Vec<Observation> = serde_json::from_str(&window.observations)?;
        if let Some(language) = window.language {
            *languages.entry(language).or_default() += window.end - window.start;
        }
        for note in notes {
            if let Some(previous) = observations
                .iter_mut()
                .rev()
                .take(12)
                .find(|previous| previous.duplicates(&note))
            {
                if previous.time_confidence + previous.text_confidence
                    < note.time_confidence + note.text_confidence
                {
                    *previous = note;
                }
            } else {
                observations.push(note);
            }
        }
    }
    observations.sort_by(|a, b| a.start_seconds.total_cmp(&b.start_seconds));
    let evidence = Evidence {
        source: "whisper",
        language: languages
            .into_iter()
            .max_by_key(|(_, frames)| *frames)
            .map(|(language, _)| language),
        state: if job.state == VoiceState::Ready {
            "ready"
        } else {
            "partial"
        },
        coverage,
        observations,
        fingerprint: &fingerprint.sha256,
        revision: OBSERVATION_VERSION.to_string(),
        engine: ENGINE,
        model: MODEL_SHA,
        reader: job.reader,
    };
    let mut encoded = serde_json::to_value(evidence)?;
    let payload = serde_json::to_vec(&encoded)?;
    encoded["evidenceDigest"] = Fingerprint::from_reader(payload.as_slice())?.sha256.into();
    Ok(serde_json::to_string(&encoded)?)
}
