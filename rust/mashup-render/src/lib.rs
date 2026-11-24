//! Render an explicit multitrack arrangement to a local stereo WAV.

mod clip;
mod mastering;
mod stretch;

use automix_core::Frame;
use automix_dsp::mix;
use clip::{Clip, ClipSpec, PreparedClip, clip_error};
use hound::{SampleFormat, WavSpec, WavWriter};
use mastering::{Meter, preserve_headroom};
use serde::{Deserialize, Serialize};
use std::error::Error;
use std::fs::{self, OpenOptions};
use std::io::BufWriter;
use std::num::NonZeroU32;
use std::path::Path;

const RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();
const BLOCK: usize = 2048;
const MAX_WAV_FRAMES: usize = (u32::MAX as usize - 36) / 4;

pub type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPlan {
    clips: Vec<ClipSpec>,
    duration_seconds: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderResult {
    pub peak: f32,
    pub true_peak: f32,
    pub rms: f32,
    pub attenuation_db: f32,
    pub frames: usize,
    pub sample_rate: u32,
}

/// Write to a new staging file. An error or a cancelled callback removes that file.
pub fn render(
    plan: RenderPlan,
    destination: &Path,
    mut progress: impl FnMut(u64, u64) -> Result<bool>,
) -> Result<RenderResult> {
    let frames = sample_position(plan.duration_seconds)?;
    if plan.clips.is_empty() || !(1..=MAX_WAV_FRAMES).contains(&frames) {
        return Err("La mezcla debe contener clips y caber en un archivo WAV".into());
    }
    let mut clips = plan
        .clips
        .into_iter()
        .enumerate()
        .map(|(index, clip)| {
            clip.prepare(index, frames)
                .map_err(|error| clip_error(index, error))
        })
        .collect::<Result<Vec<_>>>()?;
    clips.sort_by_key(PreparedClip::start);

    // Reserve a second pass so cancellation remains available while mastering.
    let work = 2 * frames;
    report(&mut progress, 0, work)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(destination)?;
    let mut staging = Staging {
        path: destination,
        keep: false,
    };
    let mut writer = WavWriter::new(
        BufWriter::new(&file),
        WavSpec {
            channels: 2,
            sample_rate: RATE.get(),
            bits_per_sample: 16,
            sample_format: SampleFormat::Int,
        },
    )?;

    let mut waiting = clips.into_iter().peekable();
    let mut active = Vec::new();
    let mut block = [[0.0; 2]; BLOCK];
    let mut scratch = [[0.0; 2]; BLOCK];
    let mut meter = Meter::new();
    for start in (0..frames).step_by(BLOCK) {
        let end = (start + BLOCK).min(frames);
        let bus = &mut block[..end - start];
        bus.fill([0.0; 2]);
        while waiting.peek().is_some_and(|clip| clip.start() < end) {
            active.push(waiting.next().expect("next clip was available").open()?);
        }
        for clip in &mut active {
            clip.mix_into(start, bus, &mut scratch)?;
        }
        active.retain(|clip: &Clip| clip.end() > end);
        let mut samples = writer.get_i16_writer((2 * bus.len()) as u32);
        for frame in bus {
            let pcm = mix(*frame, [0.0; 2], [1.0, 0.0])
                .map(|sample| (sample * f32::from(i16::MAX)).round() as i16);
            for sample in pcm {
                samples.write_sample(sample);
            }
            meter.push(pcm);
        }
        samples.flush()?;
        report(&mut progress, end, work)?;
    }
    writer.finalize()?;
    let (levels, attenuation_db) = preserve_headroom(&file, frames, meter.finish(), |done| {
        if done < frames {
            report(&mut progress, frames + done, work)?;
        }
        Ok(())
    })?;
    file.sync_all()?;
    report(&mut progress, work, work)?;
    staging.keep = true;
    Ok(RenderResult {
        peak: levels.peak,
        true_peak: levels.true_peak,
        rms: levels.rms,
        attenuation_db,
        frames,
        sample_rate: RATE.get(),
    })
}

fn report(
    progress: &mut impl FnMut(u64, u64) -> Result<bool>,
    done: usize,
    total: usize,
) -> Result<()> {
    if !progress(done as u64, total as u64)? {
        return Err("Se canceló el render de la mezcla".into());
    }
    Ok(())
}

fn sample_position(seconds: f64) -> Result<usize> {
    let frames = seconds * f64::from(RATE.get());
    if !(0.0..usize::MAX as f64).contains(&frames) {
        return Err("Tiempo de audio fuera de rango".into());
    }
    Ok(frames.round() as usize)
}

fn finite_frame(frame: Frame) -> Frame {
    frame.map(|sample| {
        if sample.is_finite() {
            sample.clamp(-8.0, 8.0)
        } else {
            0.0
        }
    })
}

struct Staging<'a> {
    path: &'a Path,
    keep: bool,
}

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_file(self.path);
        }
    }
}
