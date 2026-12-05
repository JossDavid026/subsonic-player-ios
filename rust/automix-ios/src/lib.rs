mod audio;
mod jobs;
#[allow(dead_code)]
#[path = "../../automix-android/src/voice_evidence.rs"]
mod voice_evidence;
#[cfg(feature = "whisper")]
#[path = "../../automix-android/src/whisper.rs"]
mod whisper;

use std::ffi::{CStr, CString, c_char, c_void};
use std::num::NonZeroU32;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::ptr;

use automix_stems::{StemMix, StemReader};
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

struct PlaybackStems {
    reader: StemReader,
    original: Vec<[f32; 2]>,
    muted: Vec<[f32; 2]>,
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_stems_open(
    directory: *const c_char,
    source: *const c_char,
) -> *mut c_void {
    if directory.is_null() || source.is_null() {
        return ptr::null_mut();
    }
    let result = catch_unwind(|| -> Result<PlaybackStems> {
        let directory = Path::new(unsafe { CStr::from_ptr(directory) }.to_str()?);
        let source = Path::new(unsafe { CStr::from_ptr(source) }.to_str()?);
        Ok(PlaybackStems {
            reader: StemReader::open_source(directory, Some(source))?,
            original: Vec::new(),
            muted: Vec::new(),
        })
    });
    match result {
        Ok(Ok(stems)) => Box::into_raw(Box::new(stems)).cast(),
        _ => ptr::null_mut(),
    }
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_stems_close(handle: *mut c_void) {
    if !handle.is_null() {
        drop(unsafe { Box::from_raw(handle.cast::<PlaybackStems>()) });
    }
}

// The tap consumes four consecutive blocks of stereo frames on the SCNet clock.
// A unity read minus a muted read isolates one stem, including cached overlap and headroom.
#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_stems_read(
    handle: *mut c_void,
    start: u64,
    frames: usize,
    output: *mut [f32; 2],
) -> bool {
    if handle.is_null() || output.is_null() || frames == 0 || frames > 4096 {
        return false;
    }
    matches!(
        catch_unwind(AssertUnwindSafe(|| -> Result<()> {
            let PlaybackStems {
                reader,
                original,
                muted,
            } = unsafe { &mut *handle.cast() };
            let output = unsafe { std::slice::from_raw_parts_mut(output, frames * 4) };
            let rate = NonZeroU32::new(44_100).unwrap();
            original.resize(frames, [0.0; 2]);
            original.fill([0.0; 2]);
            reader.pcm_float(start, rate, StemMix::new([0; 4], 0)?, original)?;
            muted.resize(frames, [0.0; 2]);
            for (stem, samples) in output.chunks_exact_mut(frames).enumerate() {
                muted.copy_from_slice(original);
                reader.pcm_float(start, rate, StemMix::new([0; 4], 1 << stem)?, muted)?;
                for ((out, dry), wet) in samples.iter_mut().zip(original.iter()).zip(muted.iter()) {
                    *out = [dry[0] - wet[0], dry[1] - wet[1]];
                }
            }
            Ok(())
        })),
        Ok(Ok(()))
    )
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

#[cfg(test)]
mod playback_tests {
    use super::*;
    use std::fs;

    #[test]
    fn playback_reader_returns_isolated_stereo_stems_at_a_seek() -> Result<()> {
        let directory =
            std::env::temp_dir().join(format!("ios-playback-stems-{}", std::process::id()));
        fs::create_dir(&directory)?;
        let result = (|| {
            let frames = 3;
            fs::write(
                directory.join("audio.json"),
                br#"{"frames":3,"mean":0,"deviation":1}"#,
            )?;
            fs::write(
                directory.join("source.f32"),
                [0.75_f32, -0.5]
                    .repeat(frames)
                    .into_iter()
                    .flat_map(f32::to_le_bytes)
                    .collect::<Vec<_>>(),
            )?;
            let tracks = [
                [0.125_f32, -0.0625, 0.0, 0.0, 0.0, 0.0, 0.625, -0.25],
                [0.25, -0.125, 0.0625, 0.125, -0.125, 0.25, 0.5, -0.25],
                [0.125, 0.25, -0.25, 0.125, 0.0625, 0.125, -0.375, 0.25],
            ];
            fs::write(
                directory.join("chunk-0.f32"),
                tracks
                    .into_iter()
                    .flatten()
                    .flat_map(f32::to_le_bytes)
                    .collect::<Vec<_>>(),
            )?;
            let path = CString::new(directory.to_str().unwrap())?;
            let reader = subsonic_ios_stems_open(path.as_ptr(), path.as_ptr());
            let mut output = [[[1.0; 2]; 4]; 4];
            let read =
                subsonic_ios_stems_read(reader, 1, 4, output.as_flattened_mut().as_mut_ptr());
            subsonic_ios_stems_close(reader);
            assert!(read);
            for (stem, samples) in output.iter().enumerate() {
                let channel = stem * 2;
                assert_eq!(
                    *samples,
                    [
                        [tracks[1][channel], tracks[1][channel + 1]],
                        [tracks[2][channel], tracks[2][channel + 1]],
                        [0.0; 2],
                        [0.0; 2],
                    ]
                );
            }
            Ok(())
        })();
        fs::remove_dir_all(directory)?;
        result
    }
}
