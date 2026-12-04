use super::voice_evidence::{self, Result};
#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
use super::whisper;
use jni::JNIEnv;
use jni::objects::{JClass, JString};
use jni::sys::{jint, jstring};
#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
use jni::{
    JavaVM,
    objects::{GlobalRef, JObject, JValue},
};
use std::io;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::ptr;
#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
use std::time::Instant;

#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_WhisperNative_read(
    env: JNIEnv,
    _: JClass,
    database: JString,
    scope: JString,
    audio: JString,
    fingerprint: JString,
) -> jstring {
    invoke(env, |env| {
        let [database, scope, audio, fingerprint] =
            strings(env, [database, scope, audio, fingerprint])?;
        whisper::read_evidence(
            Path::new(&database),
            &scope,
            Path::new(&audio),
            &fingerprint,
        )
    })
}

#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_WhisperNative_transcribe(
    env: JNIEnv,
    _: JClass,
    database: JString,
    scope: JString,
    audio: JString,
    fingerprint: JString,
    stems: JString,
    model: JString,
    control: JObject,
) -> jstring {
    invoke(env, |env| {
        let stems: Option<String> = (!stems.is_null())
            .then(|| env.get_string(&stems).map(Into::into))
            .transpose()?;
        let [database, scope, audio, fingerprint, model] =
            strings(env, [database, scope, audio, fingerprint, model])?;
        let control = JniControl {
            vm: env.get_java_vm()?,
            listener: env.new_global_ref(control)?,
            started: Instant::now(),
            next_poll: AtomicU64::new(0),
            aborted: AtomicBool::new(false),
            percent: AtomicI32::new(-1),
        };
        whisper::transcribe(
            Path::new(&database),
            &scope,
            Path::new(&audio),
            &fingerprint,
            stems.as_deref().map(Path::new),
            Path::new(&model),
            &control,
        )
        .map(Some)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_WhisperNative_readLrc(
    env: JNIEnv,
    _: JClass,
    database: JString,
    scope: JString,
    audio: JString,
    fingerprint: JString,
) -> jstring {
    invoke(env, |env| {
        let [database, scope, audio, fingerprint] =
            strings(env, [database, scope, audio, fingerprint])?;
        voice_evidence::read_lrc(
            Path::new(&database),
            &scope,
            Path::new(&audio),
            &fingerprint,
        )
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_WhisperNative_storeLrc(
    env: JNIEnv,
    _: JClass,
    database: JString,
    scope: JString,
    audio: JString,
    fingerprint: JString,
    encoded: JString,
) -> jstring {
    invoke(env, |env| {
        let [database, scope, audio, fingerprint, encoded] =
            strings(env, [database, scope, audio, fingerprint, encoded])?;
        voice_evidence::store_lrc(
            Path::new(&database),
            &scope,
            Path::new(&audio),
            &fingerprint,
            &encoded,
        )
        .map(Some)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_WhisperNative_readEvents(
    env: JNIEnv,
    _: JClass,
    database: JString,
    scope: JString,
    audio: JString,
    fingerprint: JString,
    source: JString,
    version: jint,
    quality: JString,
) -> jstring {
    invoke(env, |env| {
        let [database, scope, audio, fingerprint, source, quality] =
            strings(env, [database, scope, audio, fingerprint, source, quality])?;
        let Ok(version) = u32::try_from(version) else {
            return Ok(None);
        };
        voice_evidence::read_events(
            Path::new(&database),
            &scope,
            Path::new(&audio),
            &fingerprint,
            &source,
            version,
            &quality,
        )
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_subsonic_player_mashup_WhisperNative_storeEvents(
    env: JNIEnv,
    _: JClass,
    database: JString,
    scope: JString,
    audio: JString,
    fingerprint: JString,
    source: JString,
    encoded: JString,
) -> jstring {
    invoke(env, |env| {
        let [database, scope, audio, fingerprint, source, encoded] =
            strings(env, [database, scope, audio, fingerprint, source, encoded])?;
        voice_evidence::store_events(
            Path::new(&database),
            &scope,
            Path::new(&audio),
            &fingerprint,
            &source,
            &encoded,
        )
    })
}

fn strings<const N: usize>(env: &mut JNIEnv<'_>, inputs: [JString<'_>; N]) -> Result<[String; N]> {
    let mut values = std::array::from_fn(|_| String::new());
    for (output, input) in values.iter_mut().zip(inputs) {
        *output = env.get_string(&input)?.into();
    }
    Ok(values)
}

fn invoke(
    mut env: JNIEnv<'_>,
    callback: impl FnOnce(&mut JNIEnv<'_>) -> Result<Option<String>>,
) -> jstring {
    let result: Result<Option<jstring>> = catch_unwind(AssertUnwindSafe(|| {
        callback(&mut env)?
            .map(|text| env.new_string(text).map(JString::into_raw))
            .transpose()
            .map_err(Into::into)
    }))
    .unwrap_or_else(|_| Err("No se pudo leer o preparar la evidencia vocal".into()));
    match result {
        Ok(value) => value.unwrap_or(ptr::null_mut()),
        Err(error) => {
            if matches!(env.exception_check(), Ok(false)) {
                let class = if error
                    .downcast_ref::<io::Error>()
                    .is_some_and(|error| error.kind() == io::ErrorKind::Interrupted)
                {
                    "java/io/InterruptedIOException"
                } else {
                    "java/io/IOException"
                };
                let _ = env.throw_new(class, error.to_string());
            }
            ptr::null_mut()
        }
    }
}

#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
struct JniControl {
    vm: JavaVM,
    listener: GlobalRef,
    started: Instant,
    next_poll: AtomicU64,
    aborted: AtomicBool,
    percent: AtomicI32,
}

#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
impl JniControl {
    fn call(
        &self,
        name: &str,
        signature: &str,
        arguments: &[JValue<'_, '_>],
    ) -> jni::errors::Result<bool> {
        let mut env = self.vm.attach_current_thread()?;
        let result = env.call_method(self.listener.as_obj(), name, signature, arguments)?;
        if signature.ends_with('Z') {
            result.z()
        } else {
            Ok(false)
        }
    }
}

#[cfg(all(target_pointer_width = "64", feature = "whisper"))]
impl whisper::Control for JniControl {
    fn should_abort(&self) -> bool {
        if self.aborted.load(Ordering::Relaxed) {
            return true;
        }
        let elapsed = self.started.elapsed().as_millis() as u64;
        let next = self.next_poll.load(Ordering::Relaxed);
        if elapsed >= next
            && self
                .next_poll
                .compare_exchange(next, elapsed + 25, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            return self.confirm();
        }
        false
    }

    fn confirm(&self) -> bool {
        self.aborted.load(Ordering::Relaxed)
            || (self.call("shouldAbort", "()Z", &[]).unwrap_or(true) && {
                self.aborted.store(true, Ordering::Relaxed);
                true
            })
    }

    fn progress(&self, percent: i32) {
        if self.percent.fetch_max(percent, Ordering::Relaxed) < percent
            && self
                .call("progress", "(I)V", &[JValue::Int(percent)])
                .is_err()
        {
            self.aborted.store(true, Ordering::Relaxed);
        }
    }
}
