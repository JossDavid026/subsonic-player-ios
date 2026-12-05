use crate::{Result, check, path, percentage};
use automix_codec::PcmFile;
use automix_core::{Frame, PcmSource, Personality, TrackAnalysis, plan_adaptive, plan_fallback};
use automix_decode::Decoder;
use automix_dsp::enhancement::{Comparison, Enhancement, Hrtf, Settings, SpatialMode};
use automix_dsp::pitch::PitchShift;
use automix_dsp::{DjEq, equal_power, mix, stretch_overlap};
use hound::{SampleFormat, WavSpec, WavWriter};
use serde_json::{Value, json};
use std::num::NonZeroU32;
use std::path::Path;

const RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();

fn wav(output: &Path, rate: u32) -> Result<WavWriter<std::io::BufWriter<std::fs::File>>> {
    Ok(WavWriter::create(
        output,
        WavSpec {
            channels: 2,
            sample_rate: rate,
            bits_per_sample: 16,
            sample_format: SampleFormat::Int,
        },
    )?)
}

fn write(writer: &mut WavWriter<impl std::io::Write + std::io::Seek>, frame: Frame) -> Result<()> {
    for sample in frame {
        writer.write_sample((sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16)?;
    }
    Ok(())
}

pub fn decode_wav(input: &Path, output: &Path, progress: &impl Fn(i32) -> bool) -> Result<()> {
    let mut decoder = Decoder::open(input)?;
    let mut writer = wav(output, decoder.sample_rate().get())?;
    let total = decoder.estimated_frames().unwrap_or(0);
    let mut buffer = [[0.0; 2]; 4096];
    let mut done = 0;
    loop {
        let count = decoder.read_frames(&mut buffer)?;
        if count == 0 {
            break;
        }
        for &frame in &buffer[..count] {
            write(&mut writer, frame)?;
        }
        done += count as u64;
        check(progress, percentage(done, total))?;
    }
    if done == 0 {
        return Err("No hay audio para reproducir".into());
    }
    writer.finalize()?;
    Ok(())
}

pub fn render_pitch(
    input: &Path,
    output: &Path,
    semitones: i32,
    progress: &impl Fn(i32) -> bool,
) -> Result<()> {
    const BLOCK: usize = 1024;
    let mut decoder = Decoder::open(input)?;
    let rate = decoder.sample_rate().get();
    let mut shift = PitchShift::new(rate, semitones).ok_or("Tono o frecuencia fuera de rango")?;
    let mut writer = wav(output, rate)?;
    let mut skip = shift.latency();
    let total = decoder.estimated_frames().unwrap_or(0);
    let mut samples = [[0.0; 2]; BLOCK];
    let mut shifted = [[0.0; 2]; BLOCK];
    let mut written = 0;
    let mut decoded = 0;
    let mut padding = shift.latency();
    loop {
        let mut count = decoder.read_frames(&mut samples)?;
        if count == 0 {
            if decoded == 0 {
                return Err("No hay audio para reproducir".into());
            }
            if padding == 0 {
                break;
            }
            count = padding.min(BLOCK);
            padding -= count;
            samples[..count].fill([0.0; 2]);
        } else {
            decoded += count as u64;
        }
        shift.process(&samples[..count], &mut shifted[..count]);
        let discarded = skip.min(count);
        skip -= discarded;
        for &frame in &shifted[discarded..count] {
            write(&mut writer, frame)?;
            written += 1;
        }
        check(progress, percentage(written, total))?;
    }
    writer.finalize()?;
    Ok(())
}

#[cfg(test)]
mod pitch_tests {
    use super::*;

    #[test]
    fn playback_pitch_transposes_both_directions_and_preserves_frame_count() -> Result<()> {
        let directory =
            std::env::temp_dir().join(format!("subsonic-playback-pitch-{}", std::process::id()));
        std::fs::create_dir_all(&directory)?;
        let result = (|| {
            let input = directory.join("original.wav");
            let output = directory.join("shifted.wav");
            let rate = 48_000;
            for frames in [301, 72_013] {
                let mut writer = wav(&input, rate)?;
                for index in 0..frames {
                    let phase = std::f32::consts::TAU * 440.0 * index as f32 / rate as f32;
                    write(&mut writer, [0.3 * phase.sin(); 2])?;
                }
                writer.finalize()?;
                for semitones in [-6, 6] {
                    render_pitch(&input, &output, semitones, &|_| true)?;
                    let mut reader = hound::WavReader::open(&output)?;
                    assert_eq!(reader.spec().sample_rate, rate);
                    assert_eq!(reader.duration(), frames);
                    if frames > rate {
                        let signal: Vec<_> = reader
                            .samples::<i16>()
                            .step_by(2)
                            .skip(rate as usize / 4)
                            .take(rate as usize / 2)
                            .collect::<std::result::Result<_, _>>()?;
                        let crossings = signal
                            .windows(2)
                            .filter(|pair| pair[0] <= 0 && pair[1] > 0)
                            .count();
                        let expected = 440.0 * 2.0_f32.powf(semitones as f32 / 12.0);
                        assert!((crossings as f32 * 2.0 - expected).abs() < 4.0);
                    }
                }
            }
            Ok(())
        })();
        std::fs::remove_dir_all(directory)?;
        result
    }
}

pub fn transition(request: &Value, progress: &impl Fn(i32) -> bool) -> Result<Value> {
    let a: Option<TrackAnalysis> = serde_json::from_value(request["profileA"].clone())?;
    let b: Option<TrackAnalysis> = serde_json::from_value(request["profileB"].clone())?;
    let personality = match request["personality"].as_i64() {
        Some(0) => Personality::Smooth,
        Some(1) => Personality::Dj,
        Some(3) => Personality::ForcedDj,
        _ => Personality::Adaptive,
    };
    let rate = f64::from(RATE.get());
    let clock = |seconds: f64| (seconds * rate).floor() as u64;
    let position = request["position"].as_f64().ok_or("Falta la posición")?;
    let duration_a = request["durationA"]
        .as_f64()
        .ok_or("Falta la duración de salida")?;
    let duration_b = request["durationB"]
        .as_f64()
        .ok_or("Falta la duración de entrada")?;
    let requested =
        personality.crossfade_seconds(request["seconds"].as_u64().unwrap_or(0).min(12) as u32);
    let adaptive = plan_adaptive(
        a.as_ref(),
        b.as_ref(),
        position as f32,
        RATE.get(),
        personality,
    );
    let reason = adaptive.as_ref().err().map(|reason| reason.as_str());
    let planned = adaptive.ok().flatten().filter(|plan| {
        plan.outgoing.start > clock(position)
            && plan.outgoing.end <= clock(duration_a)
            && plan.incoming.end < clock(duration_b)
            && plan.outgoing.end - plan.outgoing.start <= 32 * u64::from(RATE.get())
            && plan.incoming.end - plan.incoming.start <= 32 * u64::from(RATE.get())
    });
    let beatmatched = planned.is_some();
    let plan = planned.unwrap_or_else(|| {
        plan_fallback(
            clock(duration_a),
            clock((duration_a - position).max(0.0)),
            clock((duration_b - 0.2).max(0.0)),
            clock(f64::from(requested)),
        )
    });
    let frames = (plan.outgoing.end - plan.outgoing.start) as usize;
    let incoming_frames = (plan.incoming.end - plan.incoming.start) as usize;
    if frames < 2 || incoming_frames < 2 {
        return Err("No hay tiempo para una transición".into());
    }
    let mut outgoing = vec![[0.0; 2]; frames];
    let mut incoming = vec![[0.0; 2]; incoming_frames];
    PcmFile::open(path(request, "outgoing")?, RATE)?
        .read_at(plan.outgoing.start as usize, &mut outgoing)?;
    PcmFile::open(path(request, "incoming")?, RATE)?
        .read_at(plan.incoming.start as usize, &mut incoming)?;
    let incoming = if incoming.len() == frames {
        incoming
    } else {
        stretch_overlap(RATE, incoming, frames).ok_or("Falló la adaptación de tempo")?
    };
    let mut writer = wav(path(request, "output")?, RATE.get())?;
    let mut eq = DjEq::new(RATE);
    for (index, (outgoing, incoming)) in outgoing.into_iter().zip(incoming).enumerate() {
        if index % 4096 == 0 {
            check(progress, percentage(index as u64, frames as u64))?;
        }
        let gains = equal_power(index as u64, frames as u64);
        let frame = if beatmatched {
            eq.process(
                outgoing,
                incoming,
                index as u64,
                frames as u64,
                plan.bass_swap,
                plan.attenuate_mids,
            )
        } else {
            mix(outgoing, incoming, gains)
        };
        write(&mut writer, frame)?;
    }
    writer.finalize()?;
    Ok(json!({
        "start": plan.outgoing.start as f64 / rate, "handoff": plan.incoming.end as f64 / rate,
        "duration": frames as f64 / rate, "strategy": if beatmatched { 2 } else { 1 }, "reason": reason
    }))
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_enhancement_create(rate: u32) -> *mut Enhancement {
    Enhancement::new(rate)
        .map(|dsp| Box::into_raw(Box::new(dsp)))
        .unwrap_or_default()
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_enhancement_free(dsp: *mut Enhancement) {
    if !dsp.is_null() {
        drop(unsafe { Box::from_raw(dsp) });
    }
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_enhancement_process(
    dsp: *mut Enhancement,
    pcm: *mut Frame,
    frames: usize,
    enabled: bool,
    spatial: i32,
    hrtf: i32,
    comparison: i32,
) -> i32 {
    let Some(dsp) = (unsafe { dsp.as_mut() }) else {
        return -1;
    };
    if pcm.is_null() {
        return -1;
    }
    let pcm = unsafe { std::slice::from_raw_parts_mut(pcm, frames) };
    let settings = Settings {
        enhance: enabled,
        spatial: match spatial {
            1 => SpatialMode::Soft,
            2 => SpatialMode::Immersive,
            _ => SpatialMode::Off,
        },
        hrtf: match hrtf {
            1 => Hrtf::Ku100,
            2 => Hrtf::Cipic,
            _ => Hrtf::Kemar,
        },
        comparison: match comparison {
            0 => Comparison::Original,
            2 => Comparison::Matched,
            _ => Comparison::Effects,
        },
    };
    if dsp.process(pcm, settings).is_err() {
        return -1;
    }
    i32::from(dsp.match_ready()) | (i32::from(dsp.match_limited()) << 1)
}

#[unsafe(no_mangle)]
extern "C" fn subsonic_ios_hrtf_available() -> bool {
    automix_dsp::enhancement::hrtf_available()
}
