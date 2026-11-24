use automix_analyze::{ANALYZER_VERSION, BeatEstimator, BeatGrid, BeatSession, analyze_decoder};
use automix_core::{DeepStatus, TrackAnalysis};
use automix_decode::Decoder;
use automix_store::{Fingerprint, SqliteStore};
use jni::JNIEnv;
use jni::objects::{JClass, JObject, JString, JValue};
use jni::sys::jstring;
use mashup_render::{RenderPlan, Result, render};
use std::fs::File;
use std::io::{self, Seek};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::ptr;

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_MashupNative_readProfile(
    env: JNIEnv,
    _: JClass,
    audio: JString,
    database: JString,
) -> jstring {
    invoke(env, |env| {
        let database: String = env.get_string(&database)?.into();
        let database = Path::new(&database);
        if !database.try_exists()? {
            return Ok("null".to_owned());
        }
        let audio: String = env.get_string(&audio)?.into();
        let profile = SqliteStore::open_read_only(database)?
            .get(&Fingerprint::read(Path::new(&audio))?, ANALYZER_VERSION)?;
        Ok(serde_json::to_string(&profile)?)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_MashupNative_finishPending(
    env: JNIEnv,
    _: JClass,
    audio: JString,
    track_id: JString,
    database: JString,
    progress: JObject,
) -> jstring {
    invoke(env, |env| {
        let audio: String = env.get_string(&audio)?.into();
        let track_id = env.get_string(&track_id)?.into();
        let database: String = env.get_string(&database)?.into();
        let profile = finish_pending(
            Path::new(&audio),
            track_id,
            Path::new(&database),
            |done, total| {
                if !notify(env, &progress, done, total)? {
                    return Err(io::Error::from(io::ErrorKind::Interrupted).into());
                }
                Ok(())
            },
        )?;
        Ok(serde_json::to_string(&profile)?)
    })
}

fn finish_pending(
    audio: &Path,
    track_id: String,
    database: &Path,
    mut progress: impl FnMut(u64, u64) -> Result<()>,
) -> Result<Option<TrackAnalysis>> {
    if !database.try_exists()? {
        return Ok(None);
    }
    progress(0, 0)?;
    let mut source = File::open(audio)?;
    let fingerprint = Fingerprint::from_reader(&mut source)?;
    let Some(old) = SqliteStore::open_read_only(database)?.get(&fingerprint, ANALYZER_VERSION)?
    else {
        return Ok(None);
    };
    if old.deep_status != DeepStatus::Pending {
        return Ok(Some(old));
    }
    source.rewind()?;
    let decoder = Decoder::from_source(source, audio.extension().and_then(|ext| ext.to_str()))?;
    let mut beats = StoredBeats(BeatGrid {
        beats: old.beats_secs,
        downbeats: old.downbeats_secs,
    });
    let analyzed = analyze_decoder(
        decoder,
        track_id,
        fingerprint.sha256.clone(),
        fingerprint.bytes,
        &mut beats,
        |_| Ok(()),
        &mut progress,
    )?;
    let database = SqliteStore::open(database)?;
    if let Some(latest) = database.get(&fingerprint, ANALYZER_VERSION)?
        && latest.deep_status != DeepStatus::Pending
    {
        return Ok(Some(latest));
    }
    database.save(&analyzed)?;
    Ok(Some(analyzed))
}

struct StoredBeats(BeatGrid);

impl BeatEstimator for StoredBeats {
    fn start(&mut self, _: u32) -> Result<Box<dyn BeatSession + '_>> {
        Ok(Box::new(Self(std::mem::take(&mut self.0))))
    }
}

impl BeatSession for StoredBeats {
    fn push(&mut self, _: &[f32]) -> Result<()> {
        Ok(())
    }

    fn finish(self: Box<Self>) -> Result<BeatGrid> {
        Ok(self.0)
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_MashupNative_render(
    env: JNIEnv,
    _: JClass,
    plan_json: JString,
    output: JString,
    progress: JObject,
) -> jstring {
    invoke(env, |env| {
        let json: String = env.get_string(&plan_json)?.into();
        let output: String = env.get_string(&output)?.into();
        let plan: RenderPlan = serde_json::from_str(&json)?;
        let result = render(plan, Path::new(&output), |done, total| {
            notify(env, &progress, done, total)
        })?;
        Ok(serde_json::to_string(&result)?)
    })
}

fn notify(env: &mut JNIEnv<'_>, progress: &JObject<'_>, done: u64, total: u64) -> Result<bool> {
    Ok(env
        .call_method(
            progress,
            "progress",
            "(JJ)Z",
            &[JValue::Long(done as i64), JValue::Long(total as i64)],
        )?
        .z()?)
}

fn invoke(
    mut env: JNIEnv<'_>,
    operation: impl FnOnce(&mut JNIEnv<'_>) -> Result<String>,
) -> jstring {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let json = operation(&mut env)?;
        Ok::<jstring, Box<dyn std::error::Error + Send + Sync>>(env.new_string(json)?.into_raw())
    }));
    let error = match result {
        Ok(Ok(json)) => return json,
        Ok(Err(error)) => error.to_string(),
        Err(_) => "Falló el motor de Mashup".into(),
    };
    if matches!(env.exception_check(), Ok(false)) {
        let _ = env.throw_new(
            "java/lang/IllegalStateException",
            error.lines().next().unwrap_or("Falló Mashup"),
        );
    }
    ptr::null_mut()
}
