use automix_stems::{Control, PreparationProgress, Result, StemMix, StemReader};
use jni::JNIEnv;
use jni::objects::{JByteBuffer, JClass, JObject, JString, JValue};
use jni::sys::{jboolean, jint, jlong, jstring};
use std::collections::HashMap;
use std::io;
use std::num::NonZeroUsize;
use std::path::Path;
use std::ptr;
use std::sync::{Arc, Mutex, OnceLock};

fn controls() -> &'static Mutex<HashMap<jlong, Arc<Control>>> {
    static CONTROLS: OnceLock<Mutex<HashMap<jlong, Arc<Control>>>> = OnceLock::new();
    CONTROLS.get_or_init(Mutex::default)
}

fn control(ticket: jlong) -> Result<Arc<Control>> {
    controls()
        .lock()
        .unwrap()
        .get(&ticket)
        .cloned()
        .ok_or_else(|| "Unknown stems job".into())
}

fn string(env: &mut JNIEnv<'_>, value: &JString<'_>) -> Result<String> {
    Ok(env.get_string(value)?.into())
}

fn guard<T>(
    env: &mut JNIEnv<'_>,
    fallback: T,
    work: impl FnOnce(&mut JNIEnv<'_>) -> Result<T>,
) -> T {
    let (class, error) = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(env)))
    {
        Ok(Ok(value)) => return value,
        Ok(Err(error)) => {
            let class = if error
                .downcast_ref::<io::Error>()
                .is_some_and(|error| error.kind() == io::ErrorKind::NotFound)
            {
                "java/io/FileNotFoundException"
            } else {
                "java/io/IOException"
            };
            (class, error.to_string())
        }
        Err(panic) => (
            "java/io/IOException",
            panic
                .downcast_ref::<String>()
                .map(String::as_str)
                .or_else(|| panic.downcast_ref::<&str>().copied())
                .unwrap_or("SCNet native panic")
                .to_owned(),
        ),
    };
    if env.exception_check().ok() != Some(true) {
        let _ = env.throw_new(class, error);
    }
    fallback
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_begin(
    mut env: JNIEnv,
    _: JClass,
    ticket: jlong,
) {
    guard(&mut env, (), |_| {
        let control = Arc::new(Control::new()?);
        controls().lock().unwrap().insert(ticket, control);
        Ok(())
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_stop(
    _: JNIEnv,
    _: JClass,
    ticket: jlong,
) {
    if let Ok(control) = control(ticket) {
        control.stop();
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_end(
    _: JNIEnv,
    _: JClass,
    ticket: jlong,
) {
    controls().lock().unwrap().remove(&ticket);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_prepare(
    mut env: JNIEnv,
    _: JClass,
    ticket: jlong,
    source: JString,
    cache: JString,
    model: JString,
    threads: jint,
    quality: JString,
    prefer_nnapi: jboolean,
    callback: JObject,
) -> jstring {
    guard(&mut env, ptr::null_mut(), |env| {
        let source = string(env, &source)?;
        let cache = string(env, &cache)?;
        let model = string(env, &model)?;
        let control = control(ticket)?;
        control.set_nnapi_preference(prefer_nnapi != 0);
        let quality = if quality.is_null() {
            None
        } else {
            Some(automix_codec::Quality::parse(&string(env, &quality)?)?)
        };
        let prepared = automix_stems::prepare_with_quality(
            Path::new(&source),
            Path::new(&cache),
            Path::new(&model),
            NonZeroUsize::new(threads.max(1) as usize).unwrap(),
            &control,
            usize::MAX,
            quality,
            |event| {
                let (stage, percent, done, total) = match event {
                    PreparationProgress::Verify(done, total) => (0, percent(done, total), 0, 0),
                    PreparationProgress::Decode(done, total) => (1, percent(done, total), 0, 0),
                    PreparationProgress::Encode(done, total) => (5, percent(done, total), 0, 0),
                    PreparationProgress::Separate {
                        done,
                        total,
                        fraction,
                    } => (
                        2,
                        (100.0 * (done as f32 + fraction) / total as f32) as jint,
                        done as jint,
                        total as jint,
                    ),
                };
                if report(env, &callback, stage, percent, done, total).is_err() {
                    control.stop();
                }
            },
        )?;
        Ok(env
            .new_string(format!(
                "{}|{}|{}",
                prepared.hash,
                prepared.backend.engine(),
                prepared.backend.reason,
            ))?
            .into_raw())
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_convertStorage(
    mut env: JNIEnv,
    _: JClass,
    ticket: jlong,
    directory: JString,
    quality: JString,
    callback: JObject,
) {
    guard(&mut env, (), |env| {
        let directory = string(env, &directory)?;
        let quality = automix_codec::Quality::parse(&string(env, &quality)?)?;
        let control = control(ticket)?;
        automix_stems::convert_storage(Path::new(&directory), quality, &control, |done, total| {
            if report(env, &callback, 5, percent(done, total), 0, 0).is_err() {
                control.stop();
            }
        })
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_render(
    mut env: JNIEnv,
    _: JClass,
    ticket: jlong,
    cache: JString,
    source: JString,
    output: JString,
    drums: jint,
    bass: jint,
    other: jint,
    vocals: jint,
    muted: jint,
    callback: JObject,
) {
    guard(&mut env, (), |env| {
        let cache = string(env, &cache)?;
        let source = string(env, &source)?;
        let output = string(env, &output)?;
        let control = control(ticket)?;
        automix_stems::render_comparison_source(
            Path::new(&cache),
            Some(Path::new(&source)),
            Path::new(&output),
            StemMix::new([drums, bass, other, vocals], muted.try_into()?)?,
            &control,
            |done, total| {
                if report(env, &callback, 3, percent(done as u64, total as u64), 0, 0).is_err() {
                    control.stop();
                }
            },
        )
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_subsonic_player_stems_StemNative_saveMix(
    mut env: JNIEnv,
    _: JClass,
    cache: JString,
    source: JString,
    output: JString,
    drums: jint,
    bass: jint,
    other: jint,
    vocals: jint,
    muted: jint,
) {
    guard(&mut env, (), |env| {
        let cache = string(env, &cache)?;
        let source = string(env, &source)?;
        let output = string(env, &output)?;
        let mix = StemMix::new([drums, bass, other, vocals], muted.try_into()?)?;
        automix_stems::render_saved_source(
            Path::new(&cache),
            Some(Path::new(&source)),
            Path::new(&output),
            mix,
        )
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_openLiveStems(
    mut env: JNIEnv,
    _: JClass,
    directory: JString,
    source: JString,
) -> jlong {
    guard(&mut env, 0, |env| {
        let directory = string(env, &directory)?;
        let source = string(env, &source)?;
        Ok(Box::into_raw(Box::new(StemReader::open_source(
            Path::new(&directory),
            Some(Path::new(&source)),
        )?)) as jlong)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_closeLiveStems(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) {
    if handle != 0 {
        drop(unsafe { Box::from_raw(handle as *mut StemReader) });
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_mixLiveStems(
    mut env: JNIEnv,
    _: JClass,
    handle: jlong,
    output: JByteBuffer,
    bytes: jint,
    time_us: jlong,
    rate: jint,
    channels: jint,
    encoding: jint,
    drums: jint,
    bass: jint,
    other: jint,
    vocals: jint,
    muted: jint,
    replace_unity: jboolean,
) -> jboolean {
    guard(&mut env, 0, |env| {
        let mix = StemMix::new([drums, bass, other, vocals], muted.try_into()?)?;
        if mix.is_unity() && replace_unity == 0 {
            return Ok(0);
        }
        let reader =
            unsafe { (handle as *mut StemReader).as_mut() }.ok_or("Invalid stem reader")?;
        let bytes = usize::try_from(bytes)?;
        if bytes > env.get_direct_buffer_capacity(&output)? {
            return Err("Invalid stem output size".into());
        }
        let address = env.get_direct_buffer_address(&output)?;
        let pcm = unsafe { std::slice::from_raw_parts_mut(address, bytes) };
        reader.pcm_encoded(
            time_us,
            rate.try_into()?,
            channels.try_into()?,
            mix,
            encoding,
            pcm,
        )?;
        Ok(1)
    })
}

fn percent(done: u64, total: u64) -> jint {
    if total == 0 {
        -1
    } else {
        (100 * done.min(total) / total) as jint
    }
}

fn report(
    env: &mut JNIEnv,
    callback: &JObject,
    stage: jint,
    percent: jint,
    done: jint,
    total: jint,
) -> Result<()> {
    let proceed = env
        .call_method(
            callback,
            "progress",
            "(IIII)Z",
            &[
                JValue::Int(stage),
                JValue::Int(percent),
                JValue::Int(done),
                JValue::Int(total),
            ],
        )?
        .z()?;
    if !proceed {
        return Err(std::io::Error::from(std::io::ErrorKind::Interrupted).into());
    }
    Ok(())
}
