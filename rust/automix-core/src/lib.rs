//! Platform-independent analysis contracts and transition planning.

mod planner;

pub use planner::{Personality, plan_adaptive, supports_forced_dj};
use serde::{Deserialize, Serialize};

use std::num::NonZeroU32;

pub type Frame = [f32; 2];

/// A sequential source of stereo PCM at a fixed sample rate.
pub trait PcmSource {
    type Error;

    fn sample_rate(&self) -> NonZeroU32;

    /// Returns the number of initialized frames. For a nonempty destination,
    /// zero means end of stream; short reads may occur before end of stream.
    fn read_frames(&mut self, output: &mut [Frame]) -> Result<usize, Self::Error>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum BasicStatus {
    Complete,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DeepStatus {
    Complete,
    Pending,
    Failed,
}

/// Per-bar metrics are indexed by the downbeat at the start of the bar.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrackAnalysis {
    pub track_id: String,
    pub audio_fingerprint: String,
    pub file_size_bytes: u64,
    pub duration_secs: f64,
    pub analyzed_at_unix_secs: u64,
    pub analyzer_version: u32,
    pub basic_status: BasicStatus,
    pub deep_status: DeepStatus,
    pub bpm: Option<f32>,
    pub bpm_confidence: f32,
    pub key: Option<String>,
    pub camelot: Option<String>,
    pub beats_secs: Vec<f32>,
    pub downbeats_secs: Vec<f32>,
    pub intro_secs: Option<(f32, f32)>,
    pub outro_secs: Option<(f32, f32)>,
    pub key_confidence: f32,
    pub phrase_starts_secs: Vec<f32>,
    pub entry_cues_secs: Vec<f32>,
    pub exit_cues_secs: Vec<f32>,
    pub energy: Vec<u8>,
    pub vocal_activity: Vec<u8>,
    pub bass_activity: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MixStrategy {
    Beatmatched,
    SmartCrossfade,
    Normal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FallbackReason {
    NoAnalysis,
    CrossfadeUnavailable,
    BpmDriftExcessive,
    DownbeatStarvation,
    LowConfidence,
    NoWindowFit,
    ProcessingFailed,
}

impl FallbackReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NoAnalysis => "no_analysis",
            Self::CrossfadeUnavailable => "crossfade_unavailable",
            Self::BpmDriftExcessive => "bpm_drift_excessive",
            Self::DownbeatStarvation => "downbeat_starvation",
            Self::LowConfidence => "low_confidence",
            Self::NoWindowFit => "no_window_fit",
            Self::ProcessingFailed => "processing_failed",
        }
    }
}

/// Track-local positions measured in frames at the common playback rate.
#[derive(Clone, Debug, PartialEq)]
pub struct TransitionPlan {
    pub strategy: MixStrategy,
    pub outgoing: std::ops::Range<u64>,
    pub incoming: std::ops::Range<u64>,
    pub stretch_ratio: f32,
    pub confidence: f32,
    pub bass_swap: bool,
    pub attenuate_mids: bool,
    pub fallback_reason: Option<FallbackReason>,
}

/// Uses the end of A and the start of B. Availability only caps the shared
/// duration. No audio descriptors are examined to choose either cue point.
pub fn plan_fallback(
    outgoing_end: u64,
    outgoing_available: u64,
    incoming_available: u64,
    requested: u64,
) -> TransitionPlan {
    let overlap = requested
        .min(outgoing_end)
        .min(outgoing_available)
        .min(incoming_available);
    let (strategy, reason, frames) = if overlap >= 2 {
        (
            MixStrategy::SmartCrossfade,
            FallbackReason::NoAnalysis,
            overlap,
        )
    } else {
        (MixStrategy::Normal, FallbackReason::CrossfadeUnavailable, 0)
    };
    TransitionPlan {
        strategy,
        outgoing: outgoing_end - frames..outgoing_end,
        incoming: 0..frames,
        stretch_ratio: 1.0,
        confidence: 0.0,
        bass_swap: false,
        attenuate_mids: false,
        fallback_reason: Some(reason),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_uses_track_bounds_and_caps_overlap_to_available_frames() {
        let plan = plan_fallback(48_000, 2_000, 1_000, 5_000);
        assert_eq!(plan.strategy, MixStrategy::SmartCrossfade);
        assert_eq!(plan.outgoing, 47_000..48_000);
        assert_eq!(plan.incoming, 0..1_000);
        assert_eq!(plan.stretch_ratio, 1.0);
    }

    #[test]
    fn fallback_uses_normal_handoff_when_overlap_is_impossible() {
        for (outgoing, incoming, requested) in [(0, 10, 5), (10, 1, 5), (10, 10, 0)] {
            let plan = plan_fallback(48_000, outgoing, incoming, requested);
            assert_eq!(plan.strategy, MixStrategy::Normal);
            assert_eq!(plan.outgoing, 48_000..48_000);
            assert_eq!(plan.incoming, 0..0);
        }
    }
}
