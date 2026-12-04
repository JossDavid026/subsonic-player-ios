use automix_core::{Frame, MixStrategy, PcmSource};
use automix_decode::DecodeError;
use automix_dsp::DeckGain;
use automix_playback::{DualDeck, PlaybackError};
use std::f64::consts::TAU;
use std::num::NonZeroU32;
use std::time::Duration;

const RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();
const FLAT: DeckGain = DeckGain {
    volume_db: 0.0,
    low_db: 0.0,
    mid_db: 0.0,
    high_db: 0.0,
};

struct Tone {
    rate: NonZeroU32,
    period_hz: u32,
    capacity: usize,
    position: usize,
    fail_at_end: bool,
}

impl Tone {
    fn new(period_hz: u32, capacity: usize) -> Self {
        Self {
            rate: RATE,
            period_hz,
            capacity,
            position: 0,
            fail_at_end: false,
        }
    }
}

impl PcmSource for Tone {
    type Error = DecodeError;

    fn sample_rate(&self) -> NonZeroU32 {
        self.rate
    }

    fn read_frames(&mut self, output: &mut [Frame]) -> Result<usize, DecodeError> {
        if self.position == self.capacity && self.fail_at_end {
            return Err(DecodeError::FormatChanged);
        }
        let count = output.len().min(self.capacity - self.position);
        for frame in &mut output[..count] {
            let phase =
                TAU * self.position as f64 * f64::from(self.period_hz) / f64::from(self.rate.get());
            let sample = (0.4 * phase.sin()) as f32;
            *frame = [sample, -sample / 2.0];
            self.position += 1;
        }
        Ok(count)
    }
}

fn render_remaining(decks: &mut DualDeck) -> Vec<Frame> {
    let mut frames = Vec::new();
    let mut block = [[f32::NAN; 2]; 257];
    loop {
        let count = decks.render(&mut block);
        if count == 0 {
            return frames;
        }
        frames.extend_from_slice(&block[..count]);
    }
}

#[test]
fn crossfade_preserves_power_and_continuity_across_render_blocks() {
    let size = 96_000;
    let overlap = 24_000;
    let start = size - overlap;
    let mut decks =
        DualDeck::new(Tone::new(440, size), RATE, Duration::from_millis(500), FLAT).unwrap();
    // Start A before preparing B, as the host will do during playback.
    let mut frames = vec![[0.0; 2]; 1_001];
    assert_eq!(decks.render(&mut frames), 1_001);
    assert!(
        decks
            .preload_next(|| Ok(Tone::new(880, size)), FLAT)
            .unwrap()
            >= overlap
    );
    frames.extend(render_remaining(&mut decks));

    assert_eq!(frames.len(), 2 * size - overlap);
    let transition = decks.take_transition().unwrap();
    assert_eq!(transition.plan.strategy, MixStrategy::SmartCrossfade);
    assert_eq!(transition.output_start_frame, start as u64);
    assert_eq!(transition.plan.outgoing, start as u64..size as u64);
    assert_eq!(transition.plan.incoming, 0..overlap as u64);
    assert!(decks.take_current_error().is_none());

    // 25 ms spans integer periods of both tones. Relative power stays
    // within 1%, including the first/last windows and nonaligned block edges.
    for window in frames[start - 1_200..size + 1_200].chunks_exact(1_200) {
        let power =
            window.iter().map(|frame| frame[0] * frame[0]).sum::<f32>() / window.len() as f32;
        assert!((power / 0.08 - 1.0).abs() < 0.01, "power: {power}");
    }
    let max_step = frames[start - 1..=size]
        .windows(2)
        .map(|pair| (pair[1][0] - pair[0][0]).abs())
        .fold(0.0, f32::max);
    assert!(max_step < 0.054, "largest adjacent sample step: {max_step}");
    for frame in &frames {
        assert_eq!(frame[1], -frame[0] / 2.0);
    }
}

#[test]
fn resampling_keeps_exact_duration_and_drains_the_final_partial_chunk() {
    for (input_rate, output_rate) in [(44_100, 48_000), (48_000, 44_100)] {
        let count = 47_319;
        let mut tone = Tone::new(440, count);
        tone.rate = NonZeroU32::new(input_rate).unwrap();
        let mut decks = DualDeck::new(
            tone,
            NonZeroU32::new(output_rate).unwrap(),
            Duration::ZERO,
            FLAT,
        )
        .unwrap();
        let frames = render_remaining(&mut decks);
        assert_eq!(
            frames.len(),
            count * output_rate as usize / input_rate as usize
        );
        assert!(
            frames[frames.len() - 100..]
                .iter()
                .any(|frame| frame[0].abs() > 0.3)
        );
        assert!(decks.take_current_error().is_none());
    }
}

#[test]
fn failed_queue_replacement_clears_stale_deck_without_cutting_a() {
    let mut decks =
        DualDeck::new(Tone::new(440, 1_013), RATE, Duration::from_millis(5), FLAT).unwrap();
    decks
        .preload_next(|| Ok(Tone::new(880, 1_000)), FLAT)
        .unwrap();
    assert!(
        decks
            .preload_next::<Tone>(|| Err(DecodeError::EmptyAudio), FLAT)
            .is_err()
    );
    assert_eq!(render_remaining(&mut decks).len(), 1_013);
    assert!(decks.take_transition().is_none());
}

#[test]
fn outgoing_error_drains_pcm_and_promotes_the_ready_deck_normally() {
    let duration = 1_013;
    let mut from = Tone::new(440, duration);
    from.fail_at_end = true;
    let mut decks = DualDeck::new(from, RATE, Duration::from_millis(5), FLAT).unwrap();
    decks
        .preload_next(|| Ok(Tone::new(880, 1_002)), FLAT)
        .unwrap();
    let frames = render_remaining(&mut decks);
    assert_eq!(frames.len(), duration + 1_002);
    assert!(matches!(
        decks.take_current_error(),
        Some(PlaybackError::Decode(_))
    ));
    let transition = decks.take_transition().unwrap();
    assert_eq!(transition.plan.strategy, MixStrategy::Normal);
    assert_eq!(transition.output_start_frame, duration as u64);
    assert_eq!(frames[duration], [0.0; 2]);
    assert!(frames[duration + 1][0] > 0.0);
}

#[test]
fn a_new_queue_candidate_cannot_cut_an_audible_incoming_deck() {
    let mut decks =
        DualDeck::new(Tone::new(440, 1_000), RATE, Duration::from_millis(5), FLAT).unwrap();
    decks
        .preload_next(|| Ok(Tone::new(880, 1_000)), FLAT)
        .unwrap();
    assert_eq!(decks.render(&mut [[0.0; 2]; 800]), 800);
    assert!(matches!(
        decks.clear_next(),
        Err(PlaybackError::TransitionInProgress)
    ));
    assert_eq!(render_remaining(&mut decks).len(), 960);
    assert!(decks.take_transition().is_some());
}

#[test]
fn dj_overlap_publishes_the_original_b_cue_after_stretch() {
    use automix_core::TransitionPlan;

    let rate = NonZeroU32::new(48_000).unwrap();
    let a = Tone::new(110, 96_000);
    let b = Tone {
        position: 12_000,
        ..Tone::new(220, 84_000)
    };
    let mut decks = DualDeck::new(a, rate, Duration::from_secs(1), DeckGain::default()).unwrap();
    let plan = TransitionPlan {
        strategy: MixStrategy::Beatmatched,
        outgoing: 24_000..72_000,
        incoming: 12_000..58_000,
        stretch_ratio: 46.0 / 48.0,
        confidence: 0.9,
        bass_swap: true,
        attenuate_mids: false,
        fallback_reason: None,
    };
    decks
        .preload_planned(b, DeckGain::default(), plan.clone())
        .unwrap();
    let output = render_remaining(&mut decks);
    let done = decks.take_transition().unwrap();
    assert_eq!(done.plan, plan);
    assert_eq!(done.output_handoff_frame, 72_000);
    assert_eq!(output.len(), 72_000 + 72_000 - 46_000);
    let mut reference = Tone::new(220, 84_000);
    reference.position = plan.incoming.end as usize - 1;
    let mut expected = [[0.0; 2]; 513];
    assert_eq!(
        reference.read_frames(&mut expected).unwrap(),
        expected.len()
    );
    for (actual, expected) in output[71_999..].iter().zip(&expected) {
        assert!((actual[0] - expected[0]).abs() < 1e-6);
        assert!((actual[1] - expected[1]).abs() < 1e-6);
    }
    assert!(
        output[24_000..72_000]
            .iter()
            .all(|frame| frame[0].is_finite() && frame[0].abs() < 1.0)
    );
}

#[test]
fn short_unanalyzed_incoming_keeps_a_tail_or_transfers_gaplessly_without_overlap() {
    for incoming_len in [1_003, 3_019] {
        let outgoing_len = 4_003;
        let reserve = 1_201;
        let mut decks = DualDeck::new(
            Tone::new(440, outgoing_len),
            RATE,
            Duration::from_millis(80),
            FLAT,
        )
        .unwrap();
        decks.reserve_incoming_tail(reserve);
        decks
            .preload_next(|| Ok(Tone::new(880, incoming_len)), FLAT)
            .unwrap();

        let output = render_remaining(&mut decks);
        let event = decks.take_transition().unwrap();
        let overlap = incoming_len.saturating_sub(reserve);
        let strategy = if overlap == 0 {
            MixStrategy::Normal
        } else {
            MixStrategy::SmartCrossfade
        };
        assert_eq!(event.plan.strategy, strategy);
        assert_eq!(event.output_handoff_frame, outgoing_len as u64);
        assert_eq!(event.plan.incoming.end, overlap as u64);
        assert_eq!(output.len(), outgoing_len + incoming_len - overlap);
        let mut reference = Tone::new(880, incoming_len);
        reference.position = overlap;
        let mut expected = vec![[0.0; 2]; incoming_len - overlap];
        assert_eq!(
            reference.read_frames(&mut expected).unwrap(),
            expected.len()
        );
        assert_eq!(&output[outgoing_len..], expected.as_slice());
    }
}

#[test]
fn forced_stretch_extremes_keep_signal_and_rejoin_the_incoming_waveform() {
    use automix_core::TransitionPlan;

    let rate = NonZeroU32::new(48_000).unwrap();
    for (speed, incoming) in [(0.5, 12_000), (2.0, 48_000)] {
        let mut decks =
            DualDeck::new(Tone::new(110, 60_000), rate, Duration::from_secs(1), FLAT).unwrap();
        let plan = TransitionPlan {
            strategy: MixStrategy::Beatmatched,
            outgoing: 24_000..48_000,
            incoming: 0..incoming,
            stretch_ratio: speed,
            confidence: 0.05,
            bass_swap: true,
            attenuate_mids: true,
            fallback_reason: None,
        };
        decks
            .preload_planned(Tone::new(220, 72_000), FLAT, plan.clone())
            .unwrap();
        let output = render_remaining(&mut decks);
        assert_eq!(decks.take_transition().unwrap().plan, plan);
        for block in output[24_000..48_000].chunks_exact(480) {
            assert!(
                block
                    .iter()
                    .all(|frame| frame[0].is_finite() && frame[0].abs() < 0.98)
            );
            assert!(block.iter().map(|frame| frame[0].powi(2)).sum::<f32>() / 480.0 > 0.0025);
        }
        assert!((output[48_000][0] - output[47_999][0]).abs() < 0.02);
        assert_eq!(output.len() as u64, 48_000 + 72_000 - incoming);
    }
}
