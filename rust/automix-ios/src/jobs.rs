use crate::{Result, check, path, percentage, text};
use automix_analyze::{ANALYZER_VERSION, SmallBeatThis, analyze_decoder};
use automix_codec::Quality;
use automix_core::PcmSource;
use automix_decode::Decoder;
use automix_stems::{CACHE_VERSION, Control, PreparationProgress, StemMix};
use automix_store::{Fingerprint, SqliteStore};
use serde_json::{Value, json};
use std::num::NonZeroUsize;
use std::path::PathBuf;

pub fn run(request: &Value, progress: impl Fn(i32) -> bool) -> Result<Value> {
    check(&progress, 0)?;
    match text(request, "job")? {
        "fingerprint" => {
            let file = Fingerprint::read(path(request, "audio")?)?;
            Ok(json!({ "sha256": file.sha256, "bytes": file.bytes }))
        }
        "readable" => Ok(json!(Decoder::open(path(request, "audio")?).is_ok())),
        "duration" => {
            let decoder = Decoder::open(path(request, "audio")?)?;
            Ok(json!(decoder.estimated_frames().map(|frames| frames
                as f64
                / f64::from(decoder.sample_rate().get()))))
        }
        "transcode" => {
            automix_codec::transcode(
                path(request, "audio")?,
                path(request, "output")?,
                Quality::parse(text(request, "quality")?)?,
            )?;
            Ok(Value::Null)
        }
        "decodeWav" => {
            crate::audio::decode_wav(path(request, "audio")?, path(request, "output")?, &progress)?;
            Ok(Value::Null)
        }
        "playbackPitch" => {
            let semitones = request["semitones"]
                .as_i64()
                .filter(|s| (-6..=6).contains(s))
                .ok_or("Tono fuera de rango")? as i32;
            crate::audio::render_pitch(
                path(request, "audio")?,
                path(request, "output")?,
                semitones,
                &progress,
            )?;
            Ok(Value::Null)
        }
        "separate" => separate(request, progress),
        "stemDirectory" => Ok(json!(stem_directory(request)?)),
        "stemMix" => {
            let input = path(request, "audio")?;
            let directory = stem_directory(request)?.ok_or("Prepara primero los stems")?;
            let mix = StemMix::new(
                serde_json::from_value(request["gains"].clone())?,
                serde_json::from_value(request["muted"].clone())?,
            )?;
            let output = path(request, "output")?;
            if request["compare"] == true {
                let control = ort_control(request)?;
                automix_stems::render_comparison_source(
                    &directory,
                    Some(input),
                    output,
                    mix,
                    &control,
                    |done, total| {
                        if !progress(percentage(done as u64, total as u64)) {
                            control.stop();
                        }
                    },
                )?;
            } else {
                automix_stems::render_saved_source(&directory, Some(input), output, mix)?;
            }
            Ok(Value::Null)
        }
        "cachedProfile" | "analyze" => profile(request, &progress),
        "transition" => crate::audio::transition(request, &progress),
        "mashup" => {
            let plan = serde_json::from_value(request["plan"].clone())?;
            let result = mashup_render::render(plan, path(request, "output")?, |done, total| {
                Ok(progress(percentage(done, total)))
            })?;
            Ok(serde_json::to_value(result)?)
        }
        "lrcEvidence" => Ok(json!(crate::voice_evidence::read_lrc(
            path(request, "database")?,
            text(request, "scope")?,
            path(request, "audio")?,
            text(request, "fingerprint")?,
        )?)),
        "storeLrc" => Ok(json!(crate::voice_evidence::store_lrc(
            path(request, "database")?,
            text(request, "scope")?,
            path(request, "audio")?,
            text(request, "fingerprint")?,
            text(request, "encoded")?,
        )?)),
        "storeLanguageEvents" => Ok(json!(crate::voice_evidence::store_events(
            path(request, "database")?,
            text(request, "scope")?,
            path(request, "audio")?,
            text(request, "fingerprint")?,
            text(request, "source")?,
            text(request, "encoded")?,
        )?)),
        #[cfg(feature = "whisper")]
        "whisperEvidence" => Ok(json!(crate::whisper::read_evidence(
            path(request, "database")?,
            text(request, "scope")?,
            path(request, "audio")?,
            text(request, "fingerprint")?,
        )?)),
        #[cfg(feature = "whisper")]
        "whisper" => {
            let stem = stem_directory(request)?;
            let control = WhisperControl(progress);
            Ok(json!(crate::whisper::transcribe(
                path(request, "database")?,
                text(request, "scope")?,
                path(request, "audio")?,
                text(request, "fingerprint")?,
                stem.as_deref(),
                path(request, "model")?,
                &control,
            )?))
        }
        _ => Err("Operación de audio desconocida".into()),
    }
}

fn cache(request: &Value) -> Result<PathBuf> {
    Ok(path(request, "cache")?.join(CACHE_VERSION))
}

fn stem_directory(request: &Value) -> Result<Option<PathBuf>> {
    let audio = path(request, "audio")?;
    let file = Fingerprint::read(audio)?;
    let directory = cache(request)?.join(file.sha256);
    Ok(automix_stems::is_prepared(&directory).then_some(directory))
}

fn ort_control(request: &Value) -> Result<Control> {
    let runtime = text(request, "runtime")?;
    ort::init_from(runtime)?.with_name("Subsonic iOS").commit();
    let control = Control::new()?;
    control.set_nnapi_preference(false);
    Ok(control)
}

fn separate(request: &Value, progress: impl Fn(i32) -> bool) -> Result<Value> {
    let control = ort_control(request)?;
    let quality = request["quality"]
        .as_str()
        .map(Quality::parse)
        .transpose()?;
    let elapsed = std::time::Instant::now();
    let threads = std::thread::available_parallelism().map_or(2, |count| count.get().min(3));
    let result = automix_stems::prepare_with_quality(
        path(request, "audio")?,
        &cache(request)?,
        path(request, "model")?,
        NonZeroUsize::new(threads).unwrap(),
        &control,
        usize::MAX,
        quality,
        |event| {
            let percent = match event {
                PreparationProgress::Verify(done, total) => percentage(done, total) / 20,
                PreparationProgress::Decode(done, total) => 5 + percentage(done, total) / 10,
                PreparationProgress::Separate {
                    done,
                    total,
                    fraction,
                } => 15 + (75.0 * (done as f32 + fraction) / total.max(1) as f32) as i32,
                PreparationProgress::Encode(done, total) => 90 + percentage(done, total) / 10,
            };
            if !progress(percent.clamp(0, 100)) {
                control.stop();
            }
        },
    )?;
    Ok(json!({
        "preparationMs": elapsed.elapsed().as_millis() as u64,
        "engine": result.backend.engine(), "engineReason": result.backend.reason,
        "directory": cache(request)?.join(result.hash)
    }))
}

fn profile(request: &Value, progress: &impl Fn(i32) -> bool) -> Result<Value> {
    let input = path(request, "audio")?;
    let database = path(request, "database")?;
    let fingerprint = Fingerprint::read(input)?;
    let store = SqliteStore::open(database)?;
    if let Some(analysis) = store.get(&fingerprint, ANALYZER_VERSION)? {
        if request["job"] == "cachedProfile"
            || analysis.deep_status != automix_core::DeepStatus::Pending
        {
            return Ok(serde_json::to_value(analysis)?);
        }
    }
    if request["job"] == "cachedProfile" {
        return Ok(Value::Null);
    }
    let mut beats = SmallBeatThis::with_checkpoints(
        path(request, "models")?,
        2,
        path(request, "checkpoints")?.to_owned(),
    )?;
    let profile = analyze_decoder(
        Decoder::open(input)?,
        text(request, "id")?.to_owned(),
        fingerprint.sha256,
        fingerprint.bytes,
        &mut beats,
        |quick| {
            store.save(quick)?;
            Ok(())
        },
        |done, total| check(progress, percentage(done, total)),
    )?;
    store.save(&profile)?;
    Ok(serde_json::to_value(profile)?)
}

#[cfg(feature = "whisper")]
struct WhisperControl<F>(F);

#[cfg(feature = "whisper")]
impl<F: Fn(i32) -> bool> crate::whisper::Control for WhisperControl<F> {
    fn should_abort(&self) -> bool {
        !self.0(-1)
    }
    fn progress(&self, percent: i32) {
        self.0(percent);
    }
    fn confirm(&self) -> bool {
        self.should_abort()
    }
}
