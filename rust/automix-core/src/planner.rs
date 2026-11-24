use crate::{BasicStatus, DeepStatus, FallbackReason, MixStrategy, TrackAnalysis, TransitionPlan};
use std::ops::Range;

const MAX_TEMPO_CHANGE: f32 = 0.08;
const MIN_CONFIDENCE: f32 = 0.55;
const MAX_DJ_SECONDS: f32 = 32.0;
const MIN_FORCED_SECONDS: f32 = 0.5;
const MIN_INCOMING_TAIL: f32 = 0.05;
const MIN_FORCED_SPEED: f32 = 0.5;
const MAX_FORCED_SPEED: f32 = 2.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Personality {
    Smooth,
    Dj,
    #[default]
    Adaptive,
    ForcedDj,
}

impl Personality {
    pub fn crossfade_seconds(self, requested: u32) -> u32 {
        if self == Self::Smooth && requested > 0 {
            (requested + 2).min(12)
        } else {
            requested.min(12)
        }
    }
}

struct Cue {
    seconds: Range<f32>,
    tempo: f32,
    vocal_room: f32,
    bass_room: f32,
    quality: f32,
}

struct Candidate {
    plan: TransitionPlan,
    rank: f32,
}

/// Compares tempo and key across tracks. Each cue and its vocal/bass
/// penalties come from its own track's structure.
pub fn plan_adaptive(
    outgoing: Option<&TrackAnalysis>,
    incoming: Option<&TrackAnalysis>,
    position_secs: f32,
    sample_rate: u32,
    personality: Personality,
) -> Result<Option<TransitionPlan>, FallbackReason> {
    if personality == Personality::Smooth {
        return Ok(None);
    }
    let (Some(outgoing), Some(incoming)) = (outgoing, incoming) else {
        return Err(FallbackReason::NoAnalysis);
    };
    if personality == Personality::ForcedDj {
        return plan_forced(outgoing, incoming, position_secs, sample_rate).map(Some);
    }
    if [outgoing, incoming]
        .iter()
        .any(|track| track.downbeats_secs.len() < 2)
    {
        return Err(FallbackReason::DownbeatStarvation);
    }
    let (Some(bpm_a), Some(bpm_b)) = (outgoing.bpm, incoming.bpm) else {
        return Err(FallbackReason::LowConfidence);
    };
    if ![bpm_a, bpm_b]
        .into_iter()
        .all(|bpm| (40.0..=240.0).contains(&bpm))
    {
        return Err(FallbackReason::LowConfidence);
    }
    if (bpm_a / bpm_b - 1.0).abs() > MAX_TEMPO_CHANGE {
        return Err(FallbackReason::BpmDriftExcessive);
    }
    let Some(harmonic) = camelot_score(outgoing.camelot.as_deref(), incoming.camelot.as_deref())
    else {
        return Err(FallbackReason::LowConfidence);
    };
    let confidence = [outgoing, incoming].iter().fold(1.0_f32, |value, track| {
        if track.basic_status != BasicStatus::Complete || track.deep_status != DeepStatus::Complete
        {
            return 0.0;
        }
        value.min(track.bpm_confidence).min(track.key_confidence)
    });
    if confidence < MIN_CONFIDENCE {
        return Err(FallbackReason::LowConfidence);
    }
    let (Some(outro), Some(intro)) = (outgoing.outro_secs, incoming.intro_secs) else {
        return Err(FallbackReason::NoWindowFit);
    };

    let mut best: Option<Candidate> = None;
    let mut valid_tempo = false;
    let mut has_windows = false;
    for phrase in [32, 16, 8] {
        let outgoing_cues = cues(
            outgoing,
            bpm_a,
            outro.0.max(position_secs)..outro.1,
            phrase,
            false,
        );
        let incoming_cues = cues(incoming, bpm_b, intro.0..intro.1, phrase, true);
        for a in &outgoing_cues {
            for b in &incoming_cues {
                has_windows = true;
                let ratio = a.tempo / b.tempo;
                if (ratio - 1.0).abs() > MAX_TEMPO_CHANGE {
                    continue;
                }
                valid_tempo = true;
                let tempo = 1.0 - (ratio - 1.0).abs() / MAX_TEMPO_CHANGE;
                let score = 0.30 * tempo
                    + 0.25 * harmonic
                    + 0.25 * (a.vocal_room + b.vocal_room) / 2.0
                    + 0.20 * (a.bass_room + b.bass_room) / 2.0;
                if score < MIN_CONFIDENCE {
                    continue;
                }
                let preference = if personality == Personality::Dj {
                    0.06
                } else {
                    0.025
                };
                let rank =
                    score + (a.quality + b.quality) * 0.02 + preference * phrase as f32 / 32.0;
                if best
                    .as_ref()
                    .is_some_and(|candidate| candidate.rank >= rank)
                {
                    continue;
                }
                let frames =
                    |seconds: f32| (f64::from(seconds) * f64::from(sample_rate)).round() as u64;
                best = Some(Candidate {
                    rank,
                    plan: TransitionPlan {
                        strategy: MixStrategy::Beatmatched,
                        outgoing: frames(a.seconds.start)..frames(a.seconds.end),
                        incoming: frames(b.seconds.start)..frames(b.seconds.end),
                        stretch_ratio: ratio,
                        confidence: confidence.min(score),
                        bass_swap: a.bass_room < 0.65 || b.bass_room < 0.65,
                        attenuate_mids: false,
                        fallback_reason: None,
                    },
                });
            }
        }
    }
    best.map(|candidate| Some(candidate.plan))
        .ok_or(if !has_windows {
            FallbackReason::NoWindowFit
        } else if !valid_tempo {
            FallbackReason::BpmDriftExcessive
        } else {
            FallbackReason::LowConfidence
        })
}

struct ForcedRhythm<'a> {
    track: &'a TrackAnalysis,
    period: f32,
    end: f32,
}

impl<'a> ForcedRhythm<'a> {
    fn new(track: &'a TrackAnalysis) -> Result<Self, FallbackReason> {
        let end = track.duration_secs as f32;
        let period = track
            .bpm
            .filter(|bpm| bpm.is_finite() && *bpm > 0.0)
            .map(|bpm| 60.0 / bpm)
            .unwrap_or_else(|| {
                // Older or incomplete profiles can still contain a usable grid.
                let mut gaps: Vec<_> = track
                    .beats_secs
                    .windows(2)
                    .filter(|pair| (0.0..end).contains(&pair[0]) && (0.0..end).contains(&pair[1]))
                    .map(|pair| pair[1] - pair[0])
                    .filter(|gap| *gap > 0.0)
                    .collect();
                let middle = gaps.len() / 2;
                if gaps.is_empty() {
                    0.0
                } else {
                    *gaps.select_nth_unstable_by(middle, f32::total_cmp).1
                }
            });
        let rhythm = Self { track, period, end };
        if !end.is_finite() || end < MIN_FORCED_SECONDS {
            return Err(FallbackReason::NoWindowFit);
        }
        if !period.is_finite()
            || period <= 0.0
            || rhythm.beats().take(2).count() < 2
            || rhythm.downbeats().next().is_none()
        {
            return Err(FallbackReason::DownbeatStarvation);
        }
        Ok(rhythm)
    }

    fn beats(&self) -> impl Iterator<Item = f32> {
        self.track
            .beats_secs
            .iter()
            .copied()
            .filter(|beat| (0.0..self.end).contains(beat))
    }

    fn downbeats(&self) -> impl Iterator<Item = f32> {
        self.track.downbeats_secs.iter().copied().filter(|beat| {
            (0.0..self.end).contains(beat)
                && self
                    .track
                    .beats_secs
                    .binary_search_by(|time| time.total_cmp(beat))
                    .is_ok()
        })
    }

    fn entry(&self, minimum_input: f32) -> Option<f32> {
        let usable = |cue: &f32| *cue + minimum_input + MIN_INCOMING_TAIL <= self.end;
        self.downbeats()
            .filter(usable)
            .find(|cue| {
                self.track
                    .intro_secs
                    .is_some_and(|(start, end)| (start..end).contains(cue))
            })
            .or_else(|| self.downbeats().find(usable))
            .or_else(|| self.beats().find(usable))
    }

    fn exit(&self, position: f32, window: f32) -> Option<Range<f32>> {
        let cue_for_end = |end: f32| {
            let preferred = (end - window.min(8.0 * self.period)).max(position);
            let usable = |beat: &f32| (position..=end - MIN_FORCED_SECONDS).contains(beat);
            let by_distance =
                |a: &f32, b: &f32| (a - preferred).abs().total_cmp(&(b - preferred).abs());
            // Prefer a nearby downbeat. A sparse downbeat grid can still supply an ordinary beat.
            let start = self
                .downbeats()
                .filter(usable)
                .min_by(by_distance)
                .filter(|cue| (cue - preferred).abs() <= 2.0 * self.period)
                .or_else(|| self.beats().filter(usable).min_by(by_distance))?;
            Some(start..end.min(start + window))
        };
        self.track
            .outro_secs
            .and_then(|(_, end)| cue_for_end(end.min(self.end)))
            .or_else(|| cue_for_end(self.end))
    }
}

pub fn supports_forced_dj(track: &TrackAnalysis) -> bool {
    ForcedRhythm::new(track).is_ok_and(|rhythm| {
        rhythm.entry(MIN_FORCED_SECONDS).is_some() && rhythm.exit(0.0, MAX_DJ_SECONDS).is_some()
    })
}

fn plan_forced(
    outgoing: &TrackAnalysis,
    incoming: &TrackAnalysis,
    position_secs: f32,
    sample_rate: u32,
) -> Result<TransitionPlan, FallbackReason> {
    let a = ForcedRhythm::new(outgoing)?;
    let b = ForcedRhythm::new(incoming)?;
    // The incoming source advances by this many seconds per output second.
    let speed = (b.period / a.period).clamp(MIN_FORCED_SPEED, MAX_FORCED_SPEED);
    let entry = b
        .entry(MIN_FORCED_SECONDS * speed)
        .ok_or(FallbackReason::NoWindowFit)?;
    let input_available = (b.end - entry - MIN_INCOMING_TAIL).min(MAX_DJ_SECONDS);
    let max_overlap = (input_available / speed).min(MAX_DJ_SECONDS);
    let exit = a
        .exit(position_secs, max_overlap)
        .ok_or(FallbackReason::NoWindowFit)?;
    let frames = |seconds: f32| (f64::from(seconds) * f64::from(sample_rate)).round() as u64;
    let outgoing_window = frames(exit.start)..frames(exit.end);
    if outgoing_window.end - outgoing_window.start < frames(MIN_FORCED_SECONDS) {
        return Err(FallbackReason::NoWindowFit);
    }
    let input_start = frames(entry);
    let output_frames = outgoing_window.end - outgoing_window.start;
    let input_frames =
        ((output_frames as f64 * f64::from(speed)).round() as u64).min(frames(input_available));
    Ok(TransitionPlan {
        strategy: MixStrategy::Beatmatched,
        outgoing: outgoing_window,
        incoming: input_start..input_start + input_frames,
        stretch_ratio: speed,
        confidence: outgoing.bpm_confidence.min(incoming.bpm_confidence),
        bass_swap: true,
        attenuate_mids: camelot_score(outgoing.camelot.as_deref(), incoming.camelot.as_deref())
            .is_none_or(|score| score < 0.83),
        fallback_reason: None,
    })
}

fn cues(
    track: &TrackAnalysis,
    bpm: f32,
    bounds: Range<f32>,
    phrase: usize,
    entering: bool,
) -> Vec<Cue> {
    let preferred = if entering {
        &track.entry_cues_secs
    } else {
        &track.exit_cues_secs
    };
    let bar_at = |second: f32| {
        track
            .downbeats_secs
            .binary_search_by(|beat| beat.total_cmp(&second))
            .ok()
    };
    let mut candidates = Vec::new();
    for (beat_index, &start) in track.beats_secs.iter().enumerate() {
        if !bounds.contains(&start) {
            continue;
        }
        let Some(bar) = bar_at(start) else { continue };
        let Some(&end) = track.beats_secs.get(beat_index + phrase) else {
            break;
        };
        let length = end - start;
        if end > bounds.end || !(1.0..=MAX_DJ_SECONDS).contains(&length) {
            continue;
        }
        let Some(end_bar) = bar_at(end) else { continue };
        if end_bar <= bar {
            continue;
        }
        let local_tempo = (phrase as f32) * 60.0 / length;
        let cadence = track.beats_secs[beat_index..=beat_index + phrase]
            .windows(2)
            .filter(|pair| ((pair[1] - pair[0]) * local_tempo / 60.0 - 1.0).abs() <= 0.20)
            .count();
        if (local_tempo / bpm - 1.0).abs() > MAX_TEMPO_CHANGE || cadence * 8 < phrase * 7 {
            continue;
        }
        let (Some(vocal), Some(bass), Some(energy)) = (
            track.vocal_activity.get(bar..end_bar),
            track.bass_activity.get(bar..end_bar),
            track.energy.get(bar..end_bar),
        ) else {
            continue;
        };
        let mean = |curve: &[u8]| {
            curve.iter().map(|&point| f32::from(point)).sum::<f32>() / (curve.len() as f32 * 255.0)
        };
        let cue = if entering { start } else { end };
        let preferred_cue = preferred.iter().any(|&second| (second - cue).abs() < 0.02)
            || track
                .phrase_starts_secs
                .iter()
                .any(|&second| (second - cue).abs() < 0.02);
        let edge_distance = if entering {
            start - bounds.start
        } else {
            bounds.end - end
        };
        let quality = (1.0 - edge_distance / (bounds.end - bounds.start)) * 0.55
            + if preferred_cue { 0.35 } else { 0.0 }
            + mean(energy) * 0.10;
        candidates.push(Cue {
            seconds: start..end,
            tempo: local_tempo,
            vocal_room: 1.0 - mean(vocal),
            bass_room: 1.0 - mean(bass) * 0.6,
            quality,
        });
    }
    candidates.sort_by(|a, b| b.quality.total_cmp(&a.quality));
    candidates.truncate(16);
    candidates
}

fn camelot_score(a: Option<&str>, b: Option<&str>) -> Option<f32> {
    fn parse(key: &str) -> Option<(u8, u8)> {
        let (mode, number) = key.as_bytes().split_last()?;
        let number = std::str::from_utf8(number).ok()?.parse().ok()?;
        ((1..=12).contains(&number) && matches!(mode, b'A' | b'B')).then_some((number, *mode))
    }
    let (a_number, a_mode) = parse(a?)?;
    let (b_number, b_mode) = parse(b?)?;
    let distance = a_number.abs_diff(b_number);
    Some(match (distance.min(12 - distance), a_mode == b_mode) {
        (0, true) => 1.0,
        (1, true) | (0, false) => 0.83,
        (2, true) => 0.45,
        _ => 0.10,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(bpm: f32, key: &str) -> TrackAnalysis {
        let beats: Vec<_> = (0..=256).map(|index| index as f32 * 60.0 / bpm).collect();
        let downbeats: Vec<_> = beats.iter().step_by(4).copied().collect();
        let length = beats[256];
        TrackAnalysis {
            track_id: String::new(),
            audio_fingerprint: String::new(),
            file_size_bytes: 0,
            duration_secs: f64::from(length),
            analyzed_at_unix_secs: 0,
            analyzer_version: 1,
            basic_status: BasicStatus::Complete,
            deep_status: DeepStatus::Complete,
            bpm: Some(bpm),
            bpm_confidence: 0.95,
            key: Some("C mayor".into()),
            camelot: Some(key.into()),
            key_confidence: 0.95,
            intro_secs: Some((0.0, 30.0)),
            outro_secs: Some((length - 30.0, length)),
            energy: vec![160; downbeats.len()],
            vocal_activity: vec![0; downbeats.len()],
            bass_activity: vec![245; downbeats.len()],
            phrase_starts_secs: beats.iter().step_by(16).copied().collect(),
            entry_cues_secs: vec![0.0],
            exit_cues_secs: vec![length],
            beats_secs: beats,
            downbeats_secs: downbeats,
        }
    }

    #[test]
    fn stretches_equal_phrase_counts_and_starts_on_local_downbeats() {
        let a = track(124.0, "8B");
        let b = track(120.0, "9B");
        let plan = plan_adaptive(Some(&a), Some(&b), 10.0, 48_000, Personality::Adaptive)
            .unwrap()
            .unwrap();
        let at = |times: &[f32], frame: u64| {
            times
                .iter()
                .any(|time| (f64::from(*time) * 48_000.0).round() as u64 == frame)
        };
        assert_eq!(plan.strategy, MixStrategy::Beatmatched);
        assert!(
            at(&a.downbeats_secs, plan.outgoing.start)
                && at(&b.downbeats_secs, plan.incoming.start)
        );
        assert!(
            at(&a.downbeats_secs, plan.outgoing.end) && at(&b.downbeats_secs, plan.incoming.end)
        );
        assert!((plan.stretch_ratio - 124.0 / 120.0).abs() < 0.001);
        assert!(plan.bass_swap);
    }

    #[test]
    fn reports_the_distinct_fallbacks_and_smooth_bypasses_dj() {
        let a = track(120.0, "8B");
        let mut b = track(95.0, "8B");
        let adaptive = |other: Option<&TrackAnalysis>, position| {
            plan_adaptive(Some(&a), other, position, 48_000, Personality::Adaptive)
        };
        assert_eq!(adaptive(None, 0.0), Err(FallbackReason::NoAnalysis));
        assert_eq!(
            adaptive(Some(&b), 0.0),
            Err(FallbackReason::BpmDriftExcessive)
        );
        b = track(120.0, "1A");
        b.vocal_activity.fill(255);
        let mut crowded = a.clone();
        crowded.vocal_activity.fill(255);
        assert_eq!(
            plan_adaptive(Some(&crowded), Some(&b), 0.0, 48_000, Personality::Adaptive),
            Err(FallbackReason::LowConfidence),
        );
        assert_eq!(adaptive(Some(&b), 125.0), Err(FallbackReason::NoWindowFit));
        b.downbeats_secs.clear();
        assert_eq!(
            adaptive(Some(&b), 0.0),
            Err(FallbackReason::DownbeatStarvation)
        );
        assert_eq!(
            plan_adaptive(None, None, 0.0, 48_000, Personality::Smooth),
            Ok(None)
        );
    }

    #[test]
    fn forced_dj_uses_low_confidence_grids_without_deep_analysis_or_harmonic_match() {
        let mut a = track(120.0, "12B");
        let mut b = track(90.0, "6B");
        b.bpm_confidence = 0.10;
        b.key_confidence = 0.02;
        let plan = forced(Some(&a), Some(&b), 0.0).unwrap().unwrap();
        assert_eq!(plan.strategy, MixStrategy::Beatmatched);
        assert_eq!(plan.confidence, 0.10);
        assert!(plan.bass_swap && plan.attenuate_mids);
        assert_eq!(plan.fallback_reason, None);
        assert!((plan.stretch_ratio - 4.0 / 3.0).abs() < 0.001);
        assert_eq!(plan.outgoing.start, 124 * 48_000);
        assert_eq!(plan.incoming.start, 0);

        a.outro_secs = None;
        b.bpm = None;
        b.camelot = None;
        b.basic_status = BasicStatus::Failed;
        b.deep_status = DeepStatus::Pending;
        b.intro_secs = None;
        b.downbeats_secs.truncate(1);
        assert!(supports_forced_dj(&b));
        let partial = forced(Some(&a), Some(&b), 0.0).unwrap().unwrap();
        assert!((partial.stretch_ratio - 4.0 / 3.0).abs() < 0.001);
        assert_eq!(partial.incoming.start, 0);
        assert!(partial.attenuate_mids);
    }

    #[test]
    fn forced_dj_caps_both_speed_extremes_without_falling_back() {
        let slow = track(40.0, "8B");
        let fast = track(240.0, "8B");
        for (a, b, speed) in [(&fast, &slow, 2.0), (&slow, &fast, 0.5)] {
            let plan = forced(Some(a), Some(b), 0.0).unwrap().unwrap();
            assert_eq!(plan.strategy, MixStrategy::Beatmatched);
            assert_eq!(plan.stretch_ratio, speed);
            assert!(plan.bass_swap && !plan.attenuate_mids);
            let input = (plan.incoming.end - plan.incoming.start) as f32;
            let output = (plan.outgoing.end - plan.outgoing.start) as f32;
            assert!((input / output - speed).abs() < 0.0001);
        }
    }

    #[test]
    fn forced_dj_only_rejects_missing_analysis_or_an_unusable_grid_or_window() {
        let a = track(120.0, "8B");
        let mut b = a.clone();
        assert_eq!(forced(Some(&a), None, 0.0), Err(FallbackReason::NoAnalysis));
        b.downbeats_secs.clear();
        assert_eq!(
            forced(Some(&a), Some(&b), 0.0),
            Err(FallbackReason::DownbeatStarvation)
        );
        b = a.clone();
        b.beats_secs.clear();
        assert_eq!(
            forced(Some(&a), Some(&b), 0.0),
            Err(FallbackReason::DownbeatStarvation)
        );
        b = a.clone();
        b.duration_secs = 0.2;
        assert_eq!(
            forced(Some(&a), Some(&b), 0.0),
            Err(FallbackReason::NoWindowFit)
        );
        assert_eq!(
            forced(Some(&a), Some(&a), 127.75),
            Err(FallbackReason::NoWindowFit)
        );
    }

    fn forced(
        a: Option<&TrackAnalysis>,
        b: Option<&TrackAnalysis>,
        position: f32,
    ) -> Result<Option<TransitionPlan>, FallbackReason> {
        plan_adaptive(a, b, position, 48_000, Personality::ForcedDj)
    }
}
