use automix_analyze::{ANALYZER_VERSION, SmallBeatThis, analyze_decoder, analyze_file};
use automix_core::{
    FallbackReason, Frame, MixStrategy, PcmSource, Personality, TrackAnalysis, plan_adaptive,
};
use automix_decode::{DecodeError, Decoder};
use automix_dsp::DeckGain;
#[cfg(target_pointer_width = "64")]
use automix_playback::DeckEffect;
#[cfg(not(target_pointer_width = "64"))]
use automix_playback::NoDeckEffect as DeckStems;
use automix_playback::{DualDeck, PlaybackError};
#[cfg(target_pointer_width = "64")]
use automix_stems::{StemMix, StemReader};
use automix_store::{AnalysisStatus, Fingerprint, SqliteStore};
use jni::JNIEnv;
use jni::objects::{JByteBuffer, JClass, JIntArray, JObject, JString, JValue};
use jni::sys::{jint, jlong, jlongArray};
use std::error::Error;
use std::num::NonZeroU32;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::{ptr, time::Duration};

const RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();
const MAX_BLOCK: usize = 1024;
type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

struct Player {
    decks: DualDeck<DeckStems>,
    scratch: [Frame; MAX_BLOCK],
}

#[cfg(target_pointer_width = "64")]
#[derive(Default)]
struct DeckStems {
    incoming: bool,
    directory: Option<PathBuf>,
    original: Option<PathBuf>,
    reader: Option<StemReader>,
    mix: Option<StemMix>,
}

#[cfg(target_pointer_width = "64")]
impl DeckStems {
    fn configure(
        &mut self,
        directory: Option<&Path>,
        original: Option<&Path>,
        mix: Option<StemMix>,
    ) {
        if self.directory.as_deref() != directory || self.original.as_deref() != original {
            self.original = original.map(Path::to_path_buf);
            self.directory = directory.map(Path::to_path_buf);
            self.reader = None;
        }
        self.mix = mix;
        if self.reader.is_none() && self.mix.is_some() {
            self.reader = directory.and_then(|path| StemReader::open_source(path, original).ok());
        }
    }
}

#[cfg(target_pointer_width = "64")]
impl DeckEffect for DeckStems {
    fn apply(&mut self, position: u64, frames: &mut [Frame]) {
        if let (Some(reader), Some(mix)) = (&mut self.reader, self.mix)
            && reader.pcm_float(position, RATE, mix, frames).is_err()
        {
            self.reader = None;
        }
    }
}

struct StemInputs {
    current_original: Option<PathBuf>,
    next_original: Option<PathBuf>,
    #[cfg(target_pointer_width = "64")]
    next_directory: Option<PathBuf>,
    #[cfg(target_pointer_width = "64")]
    next_mix: Option<StemMix>,
}

impl StemInputs {
    fn incoming_effect(&self) -> DeckStems {
        #[cfg(target_pointer_width = "64")]
        {
            let mut effect = DeckStems {
                incoming: true,
                ..DeckStems::default()
            };
            effect.configure(
                self.next_directory.as_deref(),
                self.next_original.as_deref(),
                self.next_mix,
            );
            effect
        }
        #[cfg(not(target_pointer_width = "64"))]
        {
            automix_playback::NoDeckEffect
        }
    }
}

fn invoke<T, F>(mut env: JNIEnv<'_>, fallback: T, operation: F) -> T
where
    F: FnOnce(&mut JNIEnv<'_>) -> Result<T>,
{
    match catch_unwind(AssertUnwindSafe(|| operation(&mut env))) {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            // File/URL identities never leave the native worker in errors.
            let _ = env.throw_new(
                "java/lang/IllegalStateException",
                error
                    .to_string()
                    .split('\n')
                    .next()
                    .unwrap_or("AutoMix error"),
            );
            fallback
        }
        Err(_) => {
            let _ = env.throw_new("java/lang/IllegalStateException", "Falló el motor AutoMix");
            fallback
        }
    }
}

fn path(env: &mut JNIEnv<'_>, value: &JString<'_>) -> Result<PathBuf> {
    let string: String = env.get_string(value)?.into();
    Ok(string.into())
}

fn seeked(path: &Path, seconds: f64) -> std::result::Result<Decoder, DecodeError> {
    let mut source = Decoder::open(path)?;
    if seconds > 0.0 && source.seek_to(seconds).is_err() {
        source = Decoder::open(path)?;
        let frames = (seconds * f64::from(source.sample_rate().get())).round() as u64;
        source.discard_frames(frames)?;
    }
    Ok(source)
}

fn profile(path: &Path, db: &SqliteStore) -> Result<Option<TrackAnalysis>> {
    db.get(&Fingerprint::read(path)?, ANALYZER_VERSION)
}

fn create(
    current: &Path,
    next: &Path,
    database: &Path,
    start_ms: u64,
    fade_seconds: u32,
    personality: Personality,
    stems: StemInputs,
) -> Result<Player> {
    let start_secs = start_ms as f64 / 1_000.0;
    let start_frame = start_ms * u64::from(RATE.get()) / 1_000;
    let (a, b) = if let Ok(db) = SqliteStore::open(database) {
        (
            profile(stems.current_original.as_deref().unwrap_or(current), &db)
                .ok()
                .flatten(),
            profile(stems.next_original.as_deref().unwrap_or(next), &db)
                .ok()
                .flatten(),
        )
    } else {
        (None, None)
    };
    let structural_limit = [
        a.as_ref().and_then(|track| track.outro_secs),
        b.as_ref().and_then(|track| track.intro_secs),
    ]
    .into_iter()
    .flatten()
    .map(|(start, end)| (end - start).max(0.0))
    .fold(personality.crossfade_seconds(fade_seconds) as f32, f32::min);
    let duration = Duration::from_secs_f32(structural_limit);
    let mut decks = DualDeck::with_effect(
        seeked(current, start_secs)?,
        RATE,
        duration,
        DeckGain::default(),
        DeckStems::default(),
    )?;
    decks.set_start_frame(start_frame);
    decks.reserve_incoming_tail(RATE.get() as usize);
    let plan = if fade_seconds == 0 && personality != Personality::ForcedDj {
        Ok(None)
    } else {
        plan_adaptive(
            a.as_ref(),
            b.as_ref(),
            start_secs as f32 + 0.20,
            RATE.get(),
            personality,
        )
    };
    let mut fallback = None;
    if let Ok(Some(plan)) = plan {
        let cue = plan.incoming.start as f64 / f64::from(RATE.get());
        match seeked(next, cue)
            .map_err(PlaybackError::from)
            .and_then(|source| {
                decks.preload_planned_with_effect(
                    source,
                    DeckGain::default(),
                    plan,
                    stems.incoming_effect(),
                )
            }) {
            Ok(()) => {
                return Ok(Player {
                    decks,
                    scratch: [[0.0; 2]; MAX_BLOCK],
                });
            }
            Err(PlaybackError::InvalidWindow) => fallback = Some(FallbackReason::NoWindowFit),
            Err(_) => fallback = Some(FallbackReason::ProcessingFailed),
        }
    } else if let Err(reason) = plan {
        fallback = Some(reason);
    }
    decks.set_fallback_reason(fallback);
    decks.preload_next_with_effect(
        || Decoder::open(next),
        DeckGain::default(),
        stems.incoming_effect(),
    )?;
    Ok(Player {
        decks,
        scratch: [[0.0; 2]; MAX_BLOCK],
    })
}

fn personality_from_id(id: jint) -> Personality {
    match id {
        0 => Personality::Smooth,
        1 => Personality::Dj,
        3 => Personality::ForcedDj,
        _ => Personality::Adaptive,
    }
}

fn optional_path(env: &mut JNIEnv<'_>, value: &JString<'_>) -> Result<Option<PathBuf>> {
    (!value.is_null()).then(|| path(env, value)).transpose()
}

#[cfg(target_pointer_width = "64")]
fn live_mix(env: &mut JNIEnv<'_>, settings: &JIntArray<'_>) -> Result<Option<StemMix>> {
    if settings.is_null() {
        return Ok(None);
    }
    let mut values = [0; 6];
    env.get_int_array_region(settings, 0, &mut values)?;
    let [drums, bass, other, voice, muted, replace_unity] = values;
    let mix = StemMix::new([drums, bass, other, voice], muted.try_into()?)?;
    Ok((replace_unity != 0 || !mix.is_unity()).then_some(mix))
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_create(
    env: JNIEnv,
    _: JClass,
    current: JString,
    next: JString,
    database: JString,
    position_ms: jlong,
    fade_seconds: jint,
    personality: jint,
    current_original: JString,
    next_original: JString,
    next_directory: JString,
    next_settings: JIntArray,
) -> jlong {
    #[cfg(not(target_pointer_width = "64"))]
    let _ = (&next_directory, &next_settings);
    invoke(env, 0, |env| {
        let stems = StemInputs {
            current_original: optional_path(env, &current_original)?,
            next_original: optional_path(env, &next_original)?,
            #[cfg(target_pointer_width = "64")]
            next_directory: optional_path(env, &next_directory)?,
            #[cfg(target_pointer_width = "64")]
            next_mix: live_mix(env, &next_settings)?,
        };
        let player = create(
            &path(env, &current)?,
            &path(env, &next)?,
            &path(env, &database)?,
            position_ms.try_into()?,
            fade_seconds.clamp(0, 12) as u32,
            personality_from_id(personality),
            stems,
        )?;
        Ok(Box::into_raw(Box::new(player)) as jlong)
    })
}

#[cfg(target_pointer_width = "64")]
#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_setDeckStems(
    env: JNIEnv,
    _: JClass,
    handle: jlong,
    incoming: jni::sys::jboolean,
    directory: JString,
    original: JString,
    settings: JIntArray,
) {
    invoke(env, (), |env| {
        let player = unsafe { (handle as *mut Player).as_mut() }.ok_or("invalid player")?;
        if let Some(effect) = player
            .decks
            .effects_mut()
            .find(|effect| effect.incoming == (incoming != 0))
        {
            effect.configure(
                optional_path(env, &directory)?.as_deref(),
                optional_path(env, &original)?.as_deref(),
                live_mix(env, &settings)?,
            );
        }
        Ok(())
    });
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_render(
    env: JNIEnv,
    _: JClass,
    handle: jlong,
    output: JByteBuffer,
) -> jint {
    invoke(env, -1, |env| {
        let player = unsafe { (handle as *mut Player).as_mut() }.ok_or("invalid player")?;
        let address = env.get_direct_buffer_address(&output)?;
        let frames = (env.get_direct_buffer_capacity(&output)? / 4).min(MAX_BLOCK);
        let count = player.decks.render(&mut player.scratch[..frames]);
        if count == 0
            && let Some(error) = player.decks.take_current_error()
        {
            return Err(error.into());
        }
        let bytes = unsafe { std::slice::from_raw_parts_mut(address, count * 4) };
        for (out, stereo) in bytes.chunks_exact_mut(4).zip(&player.scratch[..count]) {
            for (channel, sample) in out.chunks_exact_mut(2).zip(stereo) {
                channel.copy_from_slice(
                    &((sample.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes(),
                );
            }
        }
        Ok((count * 4) as jint)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_takeTransition(
    env: JNIEnv,
    _: JClass,
    handle: jlong,
) -> jlongArray {
    invoke(env, ptr::null_mut(), |env| {
        let player = unsafe { (handle as *mut Player).as_mut() }.ok_or("invalid player")?;
        let Some(transition) = player.decks.take_transition() else {
            return Ok(ptr::null_mut());
        };
        let strategy = match transition.plan.strategy {
            MixStrategy::Normal => 0,
            MixStrategy::SmartCrossfade => 1,
            MixStrategy::Beatmatched => 2,
        };
        let reason = match transition.plan.fallback_reason {
            Some(FallbackReason::NoAnalysis) => 1,
            Some(FallbackReason::BpmDriftExcessive) => 2,
            Some(FallbackReason::DownbeatStarvation) => 3,
            Some(FallbackReason::LowConfidence) => 4,
            Some(FallbackReason::NoWindowFit) => 5,
            Some(FallbackReason::CrossfadeUnavailable) => 6,
            Some(FallbackReason::ProcessingFailed) => 7,
            None => 0,
        };
        let result = env.new_long_array(6)?;
        env.set_long_array_region(
            &result,
            0,
            &[
                transition.output_start_frame as jlong,
                transition.output_handoff_frame as jlong,
                (transition.plan.incoming.end * 1000 / u64::from(RATE.get())) as jlong,
                strategy,
                reason,
                (f64::from(transition.plan.stretch_ratio) * 1_000_000.0).round() as jlong,
            ],
        )?;
        Ok(result.into_raw())
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_destroy(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) {
    if handle != 0 {
        drop(unsafe { Box::from_raw(handle as *mut Player) });
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_analysisStatus(
    env: JNIEnv,
    _: JClass,
    audio: JString,
    database: JString,
) -> jint {
    invoke(env, -1, |env| {
        let db = SqliteStore::open(&path(env, &database)?)?;
        Ok(AnalysisStatus::from_profile(profile(&path(env, &audio)?, &db)?.as_ref()) as jint)
    })
}

fn verify_audio(audio: &Path, mut progress: impl FnMut(jint) -> Result<()>) -> Result<jlong> {
    let mut source = Decoder::open(audio)?;
    let mut scratch = [[0.0; 2]; 4096];
    let total = source.estimated_frames().unwrap_or(0);
    let mut frames = 0;
    let mut reported = -1;
    loop {
        let count = source.read_frames(&mut scratch)?;
        if count == 0 {
            break;
        }
        frames += count as u64;
        let percent = if total == 0 {
            0
        } else {
            (100 * frames.min(total) / total) as jint
        };
        if percent != reported {
            progress(percent)?;
            reported = percent;
        }
    }
    if frames == 0 {
        return Err("archivo de audio vacío".into());
    }
    progress(100)?;
    Ok(std::fs::metadata(audio)?.len().try_into()?)
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_verify(
    env: JNIEnv,
    _: JClass,
    audio: JString,
) -> jlong {
    invoke(env, -1, |env| verify_audio(&path(env, &audio)?, |_| Ok(())))
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_verifyPreparedDownload(
    env: JNIEnv,
    _: JClass,
    audio: JString,
    callback: JObject,
) -> jlong {
    invoke(env, -1, |env| {
        let audio = path(env, &audio)?;
        verify_audio(&audio, |percent| {
            let proceed = env
                .call_method(
                    &callback,
                    "progress",
                    "(II)Z",
                    &[JValue::Int(0), JValue::Int(percent)],
                )?
                .z()?;
            if !proceed {
                return Err(std::io::Error::from(std::io::ErrorKind::Interrupted).into());
            }
            Ok(())
        })
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_analyze(
    env: JNIEnv,
    _: JClass,
    audio: JString,
    track_id: JString,
    database: JString,
    models: JString,
) -> jint {
    invoke(env, -1, |env| {
        let audio = path(env, &audio)?;
        let models = path(env, &models)?;
        let db = SqliteStore::open(&path(env, &database)?)?;
        let file = Fingerprint::read(&audio)?;
        let old = db.get(&file, ANALYZER_VERSION)?;
        let status = AnalysisStatus::from_profile(old.as_ref());
        if matches!(
            status,
            AnalysisStatus::Ready | AnalysisStatus::Crossfade | AnalysisStatus::ForcedReady
        ) {
            return Ok(status as jint);
        }
        let track_id = env.get_string(&track_id)?.into();
        let mut estimator = SmallBeatThis::open(&models)?;
        let analyzed = analyze_file(
            &audio,
            track_id,
            file.sha256.clone(),
            file.bytes,
            &mut estimator,
            |quick| {
                if Fingerprint::read(&audio)? != file {
                    return Err("el archivo cambió durante el análisis".into());
                }
                db.save(quick)
            },
        )?;
        db.save(&analyzed)?;
        Ok(AnalysisStatus::from_profile(Some(&analyzed)) as jint)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_analyzePrepared(
    env: JNIEnv,
    _: JClass,
    audio: JString,
    track_id: JString,
    database: JString,
    models: JString,
    checkpoints: JString,
    threads: jint,
    callback: JObject,
) -> jint {
    invoke(env, -1, |env| {
        let audio = path(env, &audio)?;
        let models = path(env, &models)?;
        let checkpoints = path(env, &checkpoints)?;
        let db = SqliteStore::open(&path(env, &database)?)?;
        let mut source = std::fs::File::open(&audio)?;
        let bytes = source.metadata()?.len();
        let track_id = env.get_string(&track_id)?.into();
        let mut report = |stage, done: u64, total: u64| -> Result<()> {
            let percent = if total == 0 {
                -1
            } else {
                (100 * done.min(total) / total) as jint
            };
            let proceed = env
                .call_method(
                    &callback,
                    "progress",
                    "(II)Z",
                    &[JValue::Int(stage), JValue::Int(percent)],
                )?
                .z()?;
            if !proceed {
                return Err(std::io::Error::from(std::io::ErrorKind::Interrupted).into());
            }
            Ok(())
        };
        report(0, 0, bytes)?;
        let file = Fingerprint::read_progress(&mut source, |done| {
            report(0, done, bytes).map_err(std::io::Error::other)
        })?;
        let old = db.get(&file, ANALYZER_VERSION)?;
        let status = AnalysisStatus::from_profile(old.as_ref());
        if !matches!(status, AnalysisStatus::Missing | AnalysisStatus::Quick) {
            return Ok(status as jint);
        }

        use std::io::Seek;
        source.rewind()?;
        let decoder = Decoder::from_source(source, audio.extension().and_then(|ext| ext.to_str()))?;
        let directory = checkpoints
            .join(ANALYZER_VERSION.to_string())
            .join(&file.sha256);
        report(1, 0, 1)?;
        let mut estimator =
            SmallBeatThis::with_checkpoints(&models, threads.max(1) as usize, directory.clone())?;
        let analyzed = analyze_decoder(
            decoder,
            track_id,
            file.sha256.clone(),
            file.bytes,
            &mut estimator,
            |_| Ok(()),
            |done, total| report(1, done, total),
        )?;
        report(1, 1, 1)?;
        db.save(&analyzed)?;
        let _ = std::fs::remove_dir_all(directory);
        Ok(AnalysisStatus::from_profile(Some(&analyzed)) as jint)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_stems_DownloadAudioNative_transcode(
    env: JNIEnv,
    _: JClass,
    input: JString,
    output: JString,
    quality: JString,
) {
    invoke(env, (), |env| {
        let input = path(env, &input)?;
        let output = path(env, &output)?;
        let quality: String = env.get_string(&quality)?.into();
        automix_codec::transcode(&input, &output, automix_codec::Quality::parse(&quality)?)
    });
}
