use automix_dsp::pitch::PitchShift;
use jni::{
    JNIEnv,
    objects::{JByteBuffer, JClass},
    sys::{jboolean, jint, jlong},
};
use std::panic::{AssertUnwindSafe, catch_unwind};

const BLOCK: usize = 1024;

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_pitchCreate(
    _: JNIEnv,
    _: JClass,
    rate: jint,
    semitones: jint,
) -> jlong {
    catch_unwind(|| PitchShift::new(rate as u32, semitones).map(Box::new))
        .ok()
        .flatten()
        .map_or(0, |shift| Box::into_raw(shift) as jlong)
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_pitchLatency(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) -> jint {
    unsafe { (handle as *const PitchShift).as_ref() }.map_or(0, |shift| shift.latency() as jint)
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_pitchDestroy(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
) {
    if handle != 0 {
        drop(unsafe { Box::from_raw(handle as *mut PitchShift) });
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_doublesymmetry_trackplayer_automix_RustAutoMix_pitchProcess(
    env: JNIEnv,
    _: JClass,
    handle: jlong,
    input: JByteBuffer,
    output: JByteBuffer,
    offset: jint,
    count: jint,
    channels: jint,
    semitones: jint,
) -> jboolean {
    catch_unwind(AssertUnwindSafe(|| -> Option<jboolean> {
        let shift = unsafe { (handle as *mut PitchShift).as_mut() }?;
        let offset = usize::try_from(offset).ok()?;
        let count = usize::try_from(count).ok()?;
        let stride = match channels {
            1 => 2,
            2 => 4,
            _ => return None,
        };
        if count == 0
            || count % stride != 0
            || offset.checked_add(count)? > env.get_direct_buffer_capacity(&input).ok()?
            || count > env.get_direct_buffer_capacity(&output).ok()?
        {
            return None;
        }
        let input = env.get_direct_buffer_address(&input).ok()?;
        let output = env.get_direct_buffer_address(&output).ok()?;
        // This bridge uses a separate direct buffer for the renderer output.
        if (input as usize + offset).abs_diff(output as usize) < count {
            return None;
        }
        let input = unsafe { std::slice::from_raw_parts(input.add(offset), count) };
        let output = unsafe { std::slice::from_raw_parts_mut(output, count) };
        let mut source = [[0.0; 2]; BLOCK];
        let mut shifted = [[0.0; 2]; BLOCK];
        shift.set_semitones(semitones);
        for (input, output) in input
            .chunks(BLOCK * stride)
            .zip(output.chunks_mut(BLOCK * stride))
        {
            let frames = input.len() / stride;
            for (frame, bytes) in source.iter_mut().zip(input.chunks_exact(stride)) {
                let pcm = |index| {
                    f32::from(i16::from_le_bytes([bytes[index], bytes[index + 1]])) / 32768.0
                };
                *frame = [pcm(0), pcm(stride - 2)];
            }
            shift.process(&source[..frames], &mut shifted[..frames]);
            for (frame, bytes) in shifted.iter().zip(output.chunks_exact_mut(stride)) {
                for (sample, bytes) in frame.iter().zip(bytes.chunks_exact_mut(2)) {
                    bytes.copy_from_slice(&((*sample * 32768.0).round() as i16).to_le_bytes());
                }
            }
        }
        Some(1)
    }))
    .ok()
    .flatten()
    .unwrap_or_default()
}
