mod audio;
mod jobs;
#[allow(dead_code)]
#[path = "../../automix-android/src/voice_evidence.rs"]
mod voice_evidence;
#[cfg(feature = "whisper")]
#[path = "../../automix-android/src/whisper.rs"]
mod whisper;

use std::ffi::{CStr, CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::ptr;

use serde_json::{Value, json};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
type Progress = extern "C" fn(*mut c_void, i32) -> bool;

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_run(
    request: *const c_char,
    callback: Option<Progress>,
    user: *mut c_void,
) -> *mut c_char {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<Value> {
        if request.is_null() {
            return Err("Falta la solicitud de audio".into());
        }
        let request: Value = serde_json::from_slice(unsafe { CStr::from_ptr(request) }.to_bytes())?;
        jobs::run(&request, |percent| {
            callback.is_none_or(|report| report(user, percent))
        })
    }));
    let response = match result {
        Ok(Ok(value)) => json!({ "value": value }),
        Ok(Err(error)) => json!({ "error": error.to_string() }),
        Err(_) => json!({ "error": "El motor Rust interrumpió la operación" }),
    };
    CString::new(response.to_string()).map_or(ptr::null_mut(), CString::into_raw)
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_free(value: *mut c_char) {
    if !value.is_null() {
        drop(unsafe { CString::from_raw(value) });
    }
}

fn text<'a>(request: &'a Value, key: &str) -> Result<&'a str> {
    request[key]
        .as_str()
        .ok_or_else(|| format!("Falta {key}").into())
}

fn path<'a>(request: &'a Value, key: &str) -> Result<&'a Path> {
    Ok(Path::new(text(request, key)?))
}

fn check(progress: &impl Fn(i32) -> bool, percent: i32) -> Result<()> {
    if progress(percent) {
        Ok(())
    } else {
        Err(std::io::Error::from(std::io::ErrorKind::Interrupted).into())
    }
}

fn percentage(done: u64, total: u64) -> i32 {
    ((100 * done.min(total)) / total.max(1)) as i32
}
