//! Bounded, local analysis of decoded stereo tracks.

mod features;
mod inference;
mod rhythm;

use automix_core::{BasicStatus, DeepStatus, PcmSource, TrackAnalysis};
use automix_decode::Decoder;
use beat_this::BeatThis;
use features::{FeatureReader, Features};
use inference::{ThreadedModel, ThreadedRuntime};
use rten::ThreadPool;
use std::error::Error;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub const ANALYZER_VERSION: u32 = 1;
// Mel tensors grow with track duration. Long recordings stay playable with crossfade.
const MAX_ANALYSIS_SECONDS: u64 = 15 * 60;
type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
type BeatModel = ThreadedModel;

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct BeatGrid {
    pub beats: Vec<f32>,
    pub downbeats: Vec<f32>,
}

pub trait BeatSession {
    fn push(&mut self, mono: &[f32]) -> Result<()>;
    fn finish(self: Box<Self>) -> Result<BeatGrid>;
}

pub trait BeatEstimator {
    fn start(&mut self, sample_rate: u32) -> Result<Box<dyn BeatSession + '_>>;
}

pub struct SmallBeatThis {
    model: BeatThis<BeatModel>,
    checkpoints: Option<PathBuf>,
}

impl SmallBeatThis {
    pub fn open(model_dir: &Path) -> Result<Self> {
        Self::load(model_dir, None, None)
    }

    pub fn with_checkpoints(
        model_dir: &Path,
        threads: usize,
        checkpoints: PathBuf,
    ) -> Result<Self> {
        std::fs::create_dir_all(&checkpoints)?;
        Self::load(model_dir, Some(threads), Some(checkpoints))
    }

    fn load(
        model_dir: &Path,
        threads: Option<usize>,
        checkpoints: Option<PathBuf>,
    ) -> Result<Self> {
        let pool = threads.map(|threads| Arc::new(ThreadPool::with_num_threads(threads)));
        let model = BeatThis::new(
            &ThreadedRuntime(pool),
            &model_dir.join("mel_spectrogram.onnx"),
            &model_dir.join("beat_this_small.onnx"),
        )?;
        Ok(Self { model, checkpoints })
    }
}

impl BeatEstimator for SmallBeatThis {
    fn start(&mut self, sample_rate: u32) -> Result<Box<dyn BeatSession + '_>> {
        Ok(Box::new(rhythm::SegmentedBeatSession::new(
            &mut self.model,
            sample_rate,
            self.checkpoints.as_deref(),
        )))
    }
}

pub struct QuickAnalysis {
    pub track: TrackAnalysis,
    windows: Vec<Features>,
}

/// A failed beat inference can still leave usable duration and tonal data.
pub fn analyze_quick<S: PcmSource>(
    track_id: String,
    audio_fingerprint: String,
    file_size_bytes: u64,
    source: S,
    estimator: &mut impl BeatEstimator,
) -> Result<QuickAnalysis>
where
    S::Error: Error + Send + Sync + 'static,
{
    analyze_quick_progress(
        track_id,
        audio_fingerprint,
        file_size_bytes,
        source,
        estimator,
        |_| Ok(()),
    )
}

fn analyze_quick_progress<S: PcmSource>(
    track_id: String,
    audio_fingerprint: String,
    file_size_bytes: u64,
    mut source: S,
    estimator: &mut impl BeatEstimator,
    mut progress: impl FnMut(u64) -> Result<()>,
) -> Result<QuickAnalysis>
where
    S::Error: Error + Send + Sync + 'static,
{
    let sample_rate = source.sample_rate().get();
    if !(8_000..=384_000).contains(&sample_rate) {
        return Err("unsupported sample rate for analysis".into());
    }
    let mut beat_session = estimator.start(sample_rate).ok();
    let mut feature_reader = FeatureReader::new(sample_rate);
    let mut stereo = [[0.0; 2]; 4096];
    let mut mono = [0.0; 4096];
    let mut frames = 0_u64;
    loop {
        let count = source.read_frames(&mut stereo)?;
        if count == 0 {
            break;
        }
        frames += count as u64;
        if frames > u64::from(sample_rate) * MAX_ANALYSIS_SECONDS {
            return Err("track exceeds the AutoMix analysis duration limit".into());
        }
        for (index, &frame) in stereo[..count].iter().enumerate() {
            let frame = frame.map(|sample| {
                if sample.is_finite() {
                    sample.clamp(-1.0, 1.0)
                } else {
                    0.0
                }
            });
            mono[index] = (frame[0] + frame[1]) * 0.5;
            feature_reader.push(frame);
        }
        progress(frames)?;
        if let Some(session) = &mut beat_session
            && session.push(&mono[..count]).is_err()
        {
            beat_session = None;
        }
    }
    if frames == 0 {
        return Err("empty audio".into());
    }
    let duration_secs = frames as f64 / f64::from(sample_rate);
    let mut grid = beat_session
        .and_then(|session| session.finish().ok())
        .unwrap_or_default();
    progress(frames)?;
    grid.beats
        .retain(|beat| (0.0..duration_secs as f32).contains(beat));
    grid.downbeats.retain(|beat| {
        grid.beats
            .binary_search_by(|time| time.total_cmp(beat))
            .is_ok()
    });
    let (bpm, bpm_confidence) = tempo(&grid.beats);
    let (key, camelot, key_confidence) = features::estimate_key(feature_reader.chroma());
    let basic_status = if bpm.is_some() && !grid.downbeats.is_empty() && key.is_some() {
        BasicStatus::Complete
    } else {
        BasicStatus::Failed
    };
    Ok(QuickAnalysis {
        windows: feature_reader.finish(),
        track: TrackAnalysis {
            track_id,
            audio_fingerprint,
            file_size_bytes,
            duration_secs,
            analyzed_at_unix_secs: SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
            analyzer_version: ANALYZER_VERSION,
            basic_status,
            deep_status: DeepStatus::Pending,
            bpm,
            bpm_confidence,
            key,
            camelot,
            key_confidence,
            beats_secs: grid.beats,
            downbeats_secs: grid.downbeats,
            intro_secs: None,
            outro_secs: None,
            phrase_starts_secs: Vec::new(),
            entry_cues_secs: Vec::new(),
            exit_cues_secs: Vec::new(),
            energy: Vec::new(),
            vocal_activity: Vec::new(),
            bass_activity: Vec::new(),
        },
    })
}

pub fn analyze_file(
    path: &Path,
    track_id: String,
    fingerprint: String,
    file_size: u64,
    estimator: &mut impl BeatEstimator,
    save_quick: impl FnMut(&TrackAnalysis) -> Result<()>,
) -> Result<TrackAnalysis> {
    analyze_decoder(
        Decoder::open(path)?,
        track_id,
        fingerprint,
        file_size,
        estimator,
        save_quick,
        |_, _| Ok(()),
    )
}

pub fn analyze_decoder(
    decoder: Decoder,
    track_id: String,
    fingerprint: String,
    file_size: u64,
    estimator: &mut impl BeatEstimator,
    mut save_quick: impl FnMut(&TrackAnalysis) -> Result<()>,
    mut progress: impl FnMut(u64, u64) -> Result<()>,
) -> Result<TrackAnalysis> {
    let total = decoder.estimated_frames().unwrap_or(0);
    let quick = analyze_quick_progress(
        track_id,
        fingerprint,
        file_size,
        decoder,
        estimator,
        |frames| progress(frames, total),
    )?;
    save_quick(&quick.track)?;
    Ok(quick.deep())
}

impl QuickAnalysis {
    pub fn deep(self) -> TrackAnalysis {
        let Self { mut track, windows } = self;
        track.deep_status = DeepStatus::Failed;
        if track.downbeats_secs.len() < 3 || windows.is_empty() {
            return track;
        }
        let end = track.duration_secs as f32;
        let peak = windows
            .iter()
            .map(|window| window.rms)
            .fold(0.0_f32, f32::max);
        if peak < 0.0001 {
            return track;
        }
        let audible = |window: &Features| window.rms >= peak * 0.025;
        let leading = windows.iter().position(audible).unwrap_or(0) as f32 * features::WINDOW_SECS;
        let trailing = ((windows.iter().rposition(audible).unwrap_or(0) + 1) as f32
            * features::WINDOW_SECS)
            .min(end);
        let region = ((trailing - leading) * 0.35).min(60.0);
        track.intro_secs = Some((leading, leading + region));
        track.outro_secs = Some((trailing - region, trailing));

        for (bar, &start) in track.downbeats_secs.iter().enumerate() {
            let stop = track.downbeats_secs.get(bar + 1).copied().unwrap_or(end);
            let from = ((start / features::WINDOW_SECS).round() as usize).min(windows.len());
            let until = ((stop / features::WINDOW_SECS).round() as usize).min(windows.len());
            let bar_windows = windows.get(from..until).unwrap_or_default();
            let mean = |value: fn(&Features) -> f32| {
                bar_windows.iter().map(value).sum::<f32>() / bar_windows.len().max(1) as f32
            };
            let quantize = |value: f32| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
            let energy = mean(|window| window.rms);
            track.energy.push(quantize((energy / peak).sqrt()));
            track
                .vocal_activity
                .push(quantize(mean(|window| window.vocal)));
            track
                .bass_activity
                .push(quantize(mean(|window| window.bass)));

            let structure_change =
                bar > 0 && track.energy[bar].abs_diff(track.energy[bar - 1]) >= 48;
            if bar.is_multiple_of(4) || structure_change {
                track.phrase_starts_secs.push(start);
            }
            if (leading..leading + region).contains(&start) && track.vocal_activity[bar] <= 160 {
                track.entry_cues_secs.push(start);
            }
            if (trailing - region..=trailing).contains(&start)
                && (bar.is_multiple_of(2) || structure_change)
            {
                track.exit_cues_secs.push(start);
            }
        }
        track.deep_status = DeepStatus::Complete;
        track
    }
}

fn tempo(beats: &[f32]) -> (Option<f32>, f32) {
    let mut intervals: Vec<f32> = beats
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .filter(|interval| (0.25..=1.5).contains(interval))
        .collect();
    if intervals.len() < 4 {
        return (None, 0.0);
    }
    intervals.sort_by(f32::total_cmp);
    let median = intervals[intervals.len() / 2];
    let stable = intervals
        .iter()
        .filter(|&&interval| (interval / median - 1.0).abs() <= 0.08)
        .count();
    let coverage = stable as f32 / (beats.len() - 1) as f32;
    (
        Some(60.0 / median),
        coverage * (stable as f32 / 12.0).min(1.0),
    )
}
