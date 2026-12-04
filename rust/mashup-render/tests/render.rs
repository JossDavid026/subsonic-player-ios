use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use mashup_render::{RenderPlan, RenderResult, Result, render};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const RATE: usize = 48_000;
const EPSILON: f32 = 0.00015;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Result<Self> {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let directory = std::env::temp_dir().join(format!("mashup-{}-{stamp}", std::process::id()));
        fs::create_dir(&directory)?;
        Ok(Self(directory))
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn wav(
        &self,
        name: &str,
        rate: usize,
        frames: usize,
        mut samples: impl FnMut(usize) -> [f32; 2],
    ) -> Result<PathBuf> {
        let file = self.path(name);
        let mut output = WavWriter::create(
            &file,
            WavSpec {
                channels: 2,
                sample_rate: rate as u32,
                bits_per_sample: 16,
                sample_format: SampleFormat::Int,
            },
        )?;
        for index in 0..frames {
            for sample in samples(index) {
                output.write_sample((sample * f32::from(i16::MAX)).round() as i16)?;
            }
        }
        output.finalize()?;
        Ok(file)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn seconds(frames: usize) -> f64 {
    frames as f64 / RATE as f64
}

fn clip(source: &Path, cue: usize, start: usize, length: usize) -> Value {
    json!({
        "sourcePath": source,
        "stem": "mix",
        "sourceStartSeconds": seconds(cue),
        "timelineStartSeconds": seconds(start),
        "durationSeconds": seconds(length),
        "playbackRate": 1.0,
        "pitchSemitones": 0.0,
        "gainDb": 0.0,
        "fadeInSeconds": 0.0,
        "fadeOutSeconds": 0.0,
    })
}

fn plan(clips: Vec<Value>, frames: usize) -> RenderPlan {
    serde_json::from_value(json!({ "clips": clips, "durationSeconds": seconds(frames) })).unwrap()
}

fn read(path: &Path) -> Result<Vec<[f32; 2]>> {
    let mut reader = WavReader::open(path)?;
    assert_eq!(reader.spec().sample_rate, RATE as u32);
    assert_eq!(reader.spec().channels, 2);
    assert_eq!(reader.spec().bits_per_sample, 16);
    let pcm = reader
        .samples::<i16>()
        .map(|result| result.map(|sample| f32::from(sample) / f32::from(i16::MAX)))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(pcm
        .chunks_exact(2)
        .map(|stereo| [stereo[0], stereo[1]])
        .collect())
}

fn render_fixture(
    root: &Fixture,
    name: &str,
    plan: RenderPlan,
) -> Result<(RenderResult, Vec<[f32; 2]>)> {
    let destination = root.path(name);
    let mut updates = Vec::new();
    let result = render(plan, &destination, |done, total| {
        updates.push((done, total));
        Ok(true)
    })?;
    let frames = read(&destination)?;
    assert_eq!(result.frames, frames.len());
    assert_eq!(result.sample_rate, RATE as u32);
    let work = 2 * result.frames as u64;
    assert_eq!(updates.first(), Some(&(0, work)));
    assert_eq!(updates.last(), Some(&(work, work)));
    assert!(
        updates
            .windows(2)
            .all(|window| window[0].0 < window[1].0 && window[0].1 == window[1].1)
    );
    assert_eq!(
        result.peak,
        frames
            .as_flattened()
            .iter()
            .copied()
            .map(f32::abs)
            .fold(0.0, f32::max)
    );
    let square_sum = frames
        .as_flattened()
        .iter()
        .map(|&sample| f64::from(sample).powi(2))
        .sum::<f64>();
    assert!(
        (f64::from(result.rms) - (square_sum / (2 * result.frames) as f64).sqrt()).abs() < 1e-6
    );
    assert!(result.true_peak >= result.peak && result.true_peak <= 0.891_250_9);
    assert!(result.attenuation_db <= 0.0);
    Ok((result, frames))
}

fn near(actual: [f32; 2], expected: [f32; 2], tolerance: f32) {
    for channel in 0..2 {
        assert!(
            (actual[channel] - expected[channel]).abs() <= tolerance,
            "actual={actual:?}, expected={expected:?}"
        );
    }
}

#[test]
fn three_layers_preserve_stereo_cues_timeline_and_silence() -> Result<()> {
    let root = Fixture::new()?;
    let first = root.wav("first.wav", RATE, 10_000, |index| {
        if index >= 400 {
            [0.2, -0.25]
        } else {
            [0.45, 0.35]
        }
    })?;
    let second = root.wav("second.wav", RATE, 9_000, |_| [0.1, 0.2])?;
    let third = root.wav("third.wav", RATE, 9_000, |_| [-0.05, 0.2])?;
    let arrangement = plan(
        vec![
            clip(&second, 0, 2200, 4000),
            clip(&first, 400, 200, 5600),
            clip(&third, 0, 3000, 1600),
        ],
        7200,
    );
    let (_, frames) = render_fixture(&root, "mix.wav", arrangement)?;
    near(frames[199], [0.0, 0.0], 0.0);
    near(frames[200], [0.2, -0.25], EPSILON);
    near(frames[2199], [0.2, -0.25], EPSILON);
    near(frames[2200], [0.3, -0.05], EPSILON);
    near(frames[3000], [0.25, 0.15], EPSILON);
    near(frames[4599], [0.25, 0.15], EPSILON);
    near(frames[4600], [0.3, -0.05], EPSILON);
    near(frames[5800], [0.1, 0.2], EPSILON);
    near(frames[6200], [0.0, 0.0], 0.0);
    Ok(())
}

#[test]
fn fades_and_automation_use_the_clip_clock_and_attenuation_uses_the_master_bus() -> Result<()> {
    let root = Fixture::new()?;
    let input = root.wav("steady.wav", RATE, 9000, |_| [0.6, -0.3])?;
    let mut adjusted = clip(&input, 0, 37, 4400);
    adjusted["gainDb"] = json!(-6.0);
    adjusted["fadeInSeconds"] = json!(seconds(81));
    adjusted["fadeOutSeconds"] = json!(seconds(81));
    adjusted["automation"] = json!([
        { "timeSeconds": seconds(100), "gainDb": -6.0 },
        { "timeSeconds": seconds(4100), "gainDb": 0.0 }
    ]);
    let (_, frames) = render_fixture(&root, "adjusted.wav", plan(vec![adjusted], 4500))?;
    for (at, automation_db, fade) in [
        (0, -6.0, 0.0),
        (40, -6.0, std::f32::consts::FRAC_1_SQRT_2),
        (100, -6.0, 1.0),
        (2100, -3.0, 1.0),
        (4100, 0.0, 1.0),
        (4359, 0.0, std::f32::consts::FRAC_1_SQRT_2),
        (4399, 0.0, 0.0),
    ] {
        let volume = 10.0_f32.powf((-6.0 + automation_db) / 20.0) * fade;
        near(frames[37 + at], [0.6 * volume, -0.3 * volume], EPSILON);
    }

    let layers = vec![clip(&input, 0, 1100, 3000); 7];
    let mut layers = layers;
    layers.push(clip(&input, 0, 0, 4200));
    let (strong, frames) = render_fixture(&root, "limited.wav", plan(layers, 4200))?;
    assert!(strong.peak > 0.75 && strong.attenuation_db < -12.0);
    let gain = 10.0_f32.powf(strong.attenuation_db / 20.0);
    near(frames[500], [0.6 * gain, -0.3 * gain], EPSILON);
    near(frames[2000], [4.8 * gain, -2.4 * gain], EPSILON);
    Ok(())
}

#[test]
fn intersample_headroom_reduces_only_audio_that_exceeds_the_ceiling() -> Result<()> {
    let root = Fixture::new()?;
    let length = 12_000;
    let ramp = 2000_f32;
    let make_signal = |amplitude: f32, i: usize| {
        let mut level = (i.min(length - 1 - i) as f32 / ramp).min(1.0);
        level *= amplitude;
        // 12 kHz with quarter-cycle steps and a 45° offset. Sample peaks are
        // 3 dB below the peaks halfway between the samples.
        let phase = std::f32::consts::FRAC_PI_4 + (i % 4) as f32 * std::f32::consts::FRAC_PI_2;
        let sample = level * phase.cos();
        [sample, sample / 2.0]
    };
    let loud = root.wav("loud.wav", RATE, length, |i| make_signal(1.10, i))?;
    let low = root.wav("low.wav", RATE, length, |i| make_signal(0.50, i))?;
    let (reduced, _) = render_fixture(
        &root,
        "reduced.wav",
        plan(vec![clip(&loud, 0, 0, length)], length),
    )?;
    let (preserved, _) = render_fixture(
        &root,
        "preserved.wav",
        plan(vec![clip(&low, 0, 0, length)], length),
    )?;
    assert!((0.89..=0.891_250_9).contains(&reduced.true_peak));
    assert!(reduced.peak < 1.10 * std::f32::consts::FRAC_1_SQRT_2 - 0.1);
    assert!(reduced.attenuation_db < -1.5);
    assert_eq!(preserved.attenuation_db, 0.0);
    assert!((preserved.peak - 0.50 * std::f32::consts::FRAC_1_SQRT_2).abs() < EPSILON);
    assert!((preserved.true_peak - 0.50).abs() < 0.001);

    let output = root.path("cancelled-master.wav");
    let error = render(
        plan(vec![clip(&loud, 0, 0, length)], length),
        &output,
        |done, _| Ok(done <= length as u64),
    )
    .unwrap_err();
    assert!(error.to_string().contains("canceló"));
    assert!(!output.exists());
    Ok(())
}

#[test]
fn shifted_and_stretched_clips_keep_exact_lengths_and_independent_pitch() -> Result<()> {
    let root = Fixture::new()?;
    let input = root.wav("tone.wav", 44_100, 2 * 44_100, |i| {
        let wave = 0.22 * (std::f32::consts::TAU * 440.0 * i as f32 / 44_100.0).sin();
        [wave, wave / 2.0]
    })?;
    let onset = 7217;
    let length = 55_499;
    for (pitch, expected_hz) in [(0, 440.0), (2, 440.0 * 2.0_f32.powf(2.0 / 12.0))] {
        let mut stretched = clip(&input, RATE / 8, onset, length);
        stretched["playbackRate"] = json!(1.12);
        stretched["pitchSemitones"] = json!(pitch);
        let (_, frames) = render_fixture(
            &root,
            &format!("pitch-{pitch}.wav"),
            plan(vec![stretched], onset + length + 35),
        )?;
        near(frames[onset - 1], [0.0; 2], 0.0);
        near(frames[onset + length], [0.0; 2], 0.0);
        let middle = &frames[onset + RATE / 4..onset + 3 * RATE / 4];
        let frequency = middle
            .windows(2)
            .filter(|window| window[0][0] <= 0.0 && window[1][0] > 0.0)
            .count() as f32
            * 2.0;
        assert!(
            (frequency - expected_hz).abs() < 8.0,
            "expected {expected_hz} Hz, measured {frequency} Hz"
        );
        assert!(
            frames[onset..onset + 960]
                .iter()
                .any(|frame| frame[0].abs() > 0.04)
        );
        assert!(
            frames[onset + length - 960..onset + length]
                .iter()
                .any(|frame| frame[0].abs() > 0.04)
        );
    }
    Ok(())
}

#[test]
fn stretching_lands_a_source_cue_on_the_project_clock() -> Result<()> {
    let root = Fixture::new()?;
    let cue = RATE / 2;
    let input = root.wav("cue.wav", RATE, 2 * RATE, |index| {
        let offset = (index as f32 - cue as f32) / 512.0;
        let pulse = 0.4
            * (-offset * offset).exp()
            * (std::f32::consts::TAU * 880.0 * index as f32 / RATE as f32).sin();
        [pulse, -pulse]
    })?;
    let from = RATE / 8;
    let start = 137;
    let length = RATE;
    let speed = 0.89;
    let mut stretched = clip(&input, from, start, length);
    stretched["playbackRate"] = json!(speed);
    let (_, frames) = render_fixture(&root, "cue-mix.wav", plan(vec![stretched], start + length))?;
    let energy = frames.iter().map(|frame| f64::from(frame[0]).powi(2));
    let total = energy.clone().sum::<f64>();
    assert!(total > 1.0);
    let center = energy
        .enumerate()
        .map(|(index, value)| index as f64 * value)
        .sum::<f64>()
        / total;
    let expected = start as f64 + (cue - from) as f64 / speed;
    assert!(
        (center - expected).abs() < 720.0,
        "expected {expected:.1}, measured {center:.1}"
    );
    Ok(())
}

#[test]
fn cancellation_and_bad_clips_delete_only_the_staging_file() -> Result<()> {
    let root = Fixture::new()?;
    let input = root.wav("tone.wav", RATE, 4096, |_| [0.3, 0.2])?;
    let output = root.path("stage.wav");
    for stop in [0, 2048, 4096, 8192] {
        let error = render(
            plan(vec![clip(&input, 0, 0, 4096)], 4096),
            &output,
            |done, _| Ok(done < stop),
        )
        .unwrap_err();
        assert!(error.to_string().contains("canceló"));
        assert!(!output.exists());
    }

    let error = render(
        plan(vec![clip(&input, 0, 0, 8192)], 8192),
        &output,
        |_, _| Ok(true),
    )
    .unwrap_err();
    assert!(error.to_string().contains("Clip 1"));
    assert!(!output.exists());
    let error = render(
        plan(vec![clip(&input, 0, 100, 4096)], 4096),
        &output,
        |_, _| Ok(true),
    )
    .unwrap_err();
    assert!(error.to_string().contains("intervalo"));
    assert!(!output.exists());

    fs::write(&output, b"existing wav")?;
    assert!(
        render(
            plan(vec![clip(&input, 0, 0, 4096)], 4096),
            &output,
            |_, _| Ok(true)
        )
        .is_err()
    );
    assert_eq!(fs::read(&output)?, b"existing wav");
    Ok(())
}

#[cfg(target_pointer_width = "64")]
#[test]
fn named_stems_exclude_residual_and_instrumental_retains_it() -> Result<()> {
    use automix_codec::{Quality, transcode};

    let root = Fixture::new()?;
    let native_rate = 44_100;
    let length = native_rate / 3;
    let original = [0.40, -0.30];
    let stem_samples = [[0.05, -0.06], [0.07, -0.04], [0.04, -0.02], [0.20, -0.10]];
    let source = root.wav("download.wav", native_rate, length, |_| original)?;

    let legacy = root.path("legacy");
    fs::create_dir(&legacy)?;
    fs::write(
        legacy.join("audio.json"),
        json!({ "frames": length, "mean": 0.0, "deviation": 1.0 }).to_string(),
    )?;
    let oscillator = |time: f64| (std::f64::consts::TAU * 440.0 * time).sin() as f32;
    let sine = |i| oscillator(i as f64 / native_rate as f64);
    let source_pcm = (0..length)
        .flat_map(|_| original.into_iter().flat_map(f32::to_le_bytes))
        .collect::<Vec<_>>();
    let stem_pcm = (0..length)
        .flat_map(|i| {
            stem_samples
                .into_iter()
                .flatten()
                .flat_map(move |sample| (sine(i) * sample).to_le_bytes())
        })
        .collect::<Vec<_>>();
    fs::write(legacy.join("source.f32"), source_pcm)?;
    fs::write(legacy.join("chunk-0.f32"), stem_pcm)?;

    let mut directories = vec![(legacy, EPSILON)];
    for quality in [Quality::Flac, Quality::Opus192] {
        let directory = root.path(quality.key());
        fs::create_dir(&directory)?;
        fs::write(
            directory.join("storage.json"),
            json!({ "frames": length, "quality": quality.key() }).to_string(),
        )?;
        for (name, samples) in ["drums", "bass", "other", "vocals"]
            .into_iter()
            .zip(stem_samples)
        {
            let input = root.wav(&format!("raw-{name}.wav"), native_rate, length, |i| {
                samples.map(|sample| sine(i) * sample / 4.0)
            })?;
            let stored =
                directory.join(format!("{}-{name}.{}", quality.key(), quality.extension()));
            transcode(&input, &stored, quality)?;
        }
        let tolerance = if quality == Quality::Flac {
            EPSILON
        } else {
            0.02
        };
        directories.push((directory, tolerance));
    }

    let wave = oscillator(seconds(RATE / 12 + 4096 - 53));
    let vocals = stem_samples[3].map(|sample| sample * wave);
    let instrumental = [original[0] - vocals[0], original[1] - vocals[1]];
    for (index, (directory, tolerance)) in directories.into_iter().enumerate() {
        for (name, expected) in [
            ("instrumental", instrumental),
            ("drums", stem_samples[0].map(|sample| sample * wave)),
            ("vocals", vocals),
        ] {
            let mut selected = clip(&source, RATE / 12, 53, RATE / 6);
            selected["stemDirectory"] = json!(directory);
            selected["stem"] = json!(name);
            let (_, output) = render_fixture(
                &root,
                &format!("{index}-{name}.wav"),
                plan(vec![selected], RATE / 6 + 53),
            )?;
            near(output[4096], expected, tolerance);
        }
    }
    Ok(())
}
