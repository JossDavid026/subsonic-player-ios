use automix_core::Frame;
use automix_dsp::enhancement::{Comparison, Enhancement, Hrtf, Settings, SpatialMode};
use jni::{
    JNIEnv,
    objects::{JByteBuffer, JClass},
    sys::{jboolean, jint, jlong},
};
use std::panic::{AssertUnwindSafe, catch_unwind};

const MAX_FRAMES: usize = 1024;

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_supportsOffline(
    _: JNIEnv,
    _: JClass,
) -> jboolean {
    u8::from(cfg!(feature = "offline"))
}

struct Pcm {
    dsp: Enhancement,
    scratch: [Frame; MAX_FRAMES],
}

fn attempt<T: Default>(operation: impl FnOnce() -> Option<T>) -> T {
    catch_unwind(AssertUnwindSafe(operation))
        .ok()
        .flatten()
        .unwrap_or_default()
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_enhancementCreate(
    _: JNIEnv,
    _: JClass,
    rate: jint,
) -> jlong {
    attempt(|| {
        let dsp = Enhancement::new(rate.try_into().ok()?).ok()?;
        Some(Box::into_raw(Box::new(Pcm {
            dsp,
            scratch: [[0.0; 2]; MAX_FRAMES],
        })) as jlong)
    })
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_enhancementDestroy(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) {
    if handle != 0 {
        // Kotlin confines the handle to a single output thread.
        drop(unsafe { Box::from_raw(handle as *mut Pcm) });
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_enhancementRestartLoudness(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) {
    if let Some(pcm) = unsafe { (handle as *mut Pcm).as_mut() } {
        pcm.dsp.restart_loudness();
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_enhancementMatchStatus(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) -> jint {
    let Some(pcm) = (unsafe { (handle as *const Pcm).as_ref() }) else {
        return 0;
    };
    i32::from(pcm.dsp.match_ready()) | (i32::from(pcm.dsp.match_limited()) << 1)
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_enhancementHrtfAvailable(
    _: JNIEnv,
    _: JClass,
) -> jboolean {
    u8::from(automix_dsp::enhancement::hrtf_available())
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_enhancementProcess(
    env: JNIEnv,
    _: JClass,
    handle: jlong,
    input: JByteBuffer,
    output: JByteBuffer,
    input_offset: jint,
    output_offset: jint,
    count: jint,
    channels: jint,
    flags: jint,
) -> jboolean {
    attempt(|| {
        let pcm = unsafe { (handle as *mut Pcm).as_mut() }?;
        let (input_offset, output_offset, count) = (
            usize::try_from(input_offset).ok()?,
            usize::try_from(output_offset).ok()?,
            usize::try_from(count).ok()?,
        );
        let channels = match channels {
            1 => 1,
            2 => 2,
            _ => return None,
        };
        let stride = channels * 2;
        if count % stride != 0
            || count / stride > MAX_FRAMES
            || input_offset.checked_add(count)? > env.get_direct_buffer_capacity(&input).ok()?
            || output_offset.checked_add(count)? > env.get_direct_buffer_capacity(&output).ok()?
        {
            return None;
        }
        let input = env.get_direct_buffer_address(&input).ok()?;
        let output = env.get_direct_buffer_address(&output).ok()?;
        let frames = &mut pcm.scratch[..count / stride];
        {
            // The two buffers may alias for AudioTrack. Release the read view
            // before taking the write view, and commit only after DSP succeeds.
            let bytes = unsafe { std::slice::from_raw_parts(input.add(input_offset), count) };
            for (frame, bytes) in frames.iter_mut().zip(bytes.chunks_exact(stride)) {
                let left = i16::from_le_bytes([bytes[0], bytes[1]]);
                let right = if channels == 2 {
                    i16::from_le_bytes([bytes[2], bytes[3]])
                } else {
                    left
                };
                *frame = [left, right].map(|sample| f32::from(sample) / 32768.0);
            }
        }
        let spatial = match (flags >> 1) & 3 {
            1 if channels == 2 => SpatialMode::Soft,
            2 if channels == 2 => SpatialMode::Immersive,
            _ => SpatialMode::Off,
        };
        let settings = Settings {
            enhance: flags & 1 != 0,
            spatial,
            hrtf: match (flags >> 3) & 3 {
                1 => Hrtf::Ku100,
                2 => Hrtf::Cipic,
                _ => Hrtf::Kemar,
            },
            comparison: match (flags >> 5) & 3 {
                1 => Comparison::Original,
                2 => Comparison::Matched,
                _ => Comparison::Effects,
            },
        };
        pcm.dsp.process(frames, settings).ok()?;
        if frames.iter().flatten().any(|sample| !sample.is_finite()) {
            return None;
        }
        let bytes = unsafe { std::slice::from_raw_parts_mut(output.add(output_offset), count) };
        for (frame, bytes) in frames.iter().zip(bytes.chunks_exact_mut(stride)) {
            for (sample, bytes) in frame.iter().zip(bytes.chunks_exact_mut(2)) {
                let sample = (sample * 32768.0).round() as i16;
                bytes.copy_from_slice(&sample.to_le_bytes());
            }
        }
        Some(1)
    })
}
