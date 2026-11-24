//! Dual Deck producer for local playback and offline renders.

mod resample;
pub use resample::RateConverter;

use automix_core::{FallbackReason, Frame, MixStrategy, PcmSource, TransitionPlan, plan_fallback};
use automix_decode::DecodeError;
use automix_dsp::{DeckEq, DeckGain, DjEq, equal_power, mix, stretch_overlap};
use std::collections::VecDeque;
use std::error::Error;
use std::fmt;
use std::num::NonZeroU32;
use std::time::Duration;

const BLOCK_FRAMES: usize = 512;

#[derive(Debug)]
pub enum PlaybackError {
    Decode(DecodeError),
    Resample(Box<dyn Error + Send + Sync>),
    UnsupportedRate(u32),
    InvalidDuration,
    EmptyDeck,
    TransitionInProgress,
    InvalidWindow,
    StretchFailed,
}

impl fmt::Display for PlaybackError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Decode(error) => error.fmt(formatter),
            Self::Resample(error) => write!(formatter, "resampling failed: {error}"),
            Self::UnsupportedRate(rate) => write!(formatter, "unsupported sample rate: {rate} Hz"),
            Self::InvalidDuration => {
                formatter.write_str("crossfade duration cannot be represented in frames")
            }
            Self::InvalidWindow => formatter.write_str("transition window is unavailable"),
            Self::StretchFailed => formatter.write_str("incoming overlap could not be stretched"),
            Self::EmptyDeck => formatter.write_str("the next deck has no PCM at the output rate"),
            Self::TransitionInProgress => formatter.write_str("both decks are already audible"),
        }
    }
}

impl Error for PlaybackError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Decode(error) => Some(error),
            Self::Resample(error) => Some(&**error),
            _ => None,
        }
    }
}

impl From<DecodeError> for PlaybackError {
    fn from(error: DecodeError) -> Self {
        Self::Decode(error)
    }
}

type Source = dyn PcmSource<Error = DecodeError> + Send;

pub trait DeckEffect {
    /// Process PCM on the track's clock, at the common output rate, before EQ and mixing.
    fn apply(&mut self, position: u64, frames: &mut [Frame]);
}

#[derive(Default)]
pub struct NoDeckEffect;

impl DeckEffect for NoDeckEffect {
    fn apply(&mut self, _: u64, _: &mut [Frame]) {}
}

struct Deck<E> {
    source: Box<Source>,
    converter: Option<Box<RateConverter>>,
    eq: DeckEq,
    buffered: VecDeque<Frame>,
    position: u64,
    ended: bool,
    failed: bool,
    effect: E,
}

impl<E: DeckEffect> Deck<E> {
    fn new(
        source: Box<Source>,
        rate: NonZeroU32,
        gain: DeckGain,
        effect: E,
    ) -> Result<Self, PlaybackError> {
        let input_rate = source.sample_rate();
        let converter = if input_rate != rate {
            Some(Box::new(RateConverter::new(input_rate, rate)?))
        } else {
            None
        };
        Ok(Self {
            source,
            converter,
            eq: DeckEq::new(rate, gain),
            buffered: VecDeque::new(),
            position: 0,
            ended: false,
            failed: false,
            effect,
        })
    }

    fn fill_to(&mut self, target: usize) -> Result<(), PlaybackError> {
        if self.ended || self.buffered.len() >= target {
            return Ok(());
        }
        let mut block = [[0.0; 2]; BLOCK_FRAMES];
        while self.buffered.len() < target {
            let count = if let Some(converter) = &mut self.converter {
                converter.read_frames(&mut *self.source, &mut block)
            } else {
                self.source.read_frames(&mut block).map_err(Into::into)
            };
            match count {
                Ok(0) => {
                    self.ended = true;
                    break;
                }
                Ok(count) => self.buffered.extend(&block[..count]),
                Err(error) => {
                    self.failed = true;
                    self.ended = true;
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    fn pop_frame(&mut self) -> Option<Frame> {
        let mut frame = self.buffered.pop_front()?;
        self.effect
            .apply(self.position, std::slice::from_mut(&mut frame));
        self.position += 1;
        Some(self.eq.process(frame))
    }
}

#[derive(Debug, PartialEq)]
pub struct CompletedTransition {
    pub plan: TransitionPlan,
    pub output_start_frame: u64,
    pub output_handoff_frame: u64,
}

pub struct DualDeck<E = NoDeckEffect> {
    sample_rate: NonZeroU32,
    fade_frames: usize,
    incoming_tail_frames: usize,
    current: Deck<E>,
    next: Option<Deck<E>>,
    planned: Option<TransitionPlan>,
    staged: Option<TransitionPlan>,
    stretched: Vec<Frame>,
    dj_eq: DjEq,
    fallback_reason: Option<FallbackReason>,
    last_transition: Option<CompletedTransition>,
    current_error: Option<PlaybackError>,
    written_frames: u64,
}

impl DualDeck {
    pub fn new(
        source: impl PcmSource<Error = DecodeError> + Send + 'static,
        sample_rate: NonZeroU32,
        crossfade: Duration,
        gain: DeckGain,
    ) -> Result<Self, PlaybackError> {
        Self::with_effect(source, sample_rate, crossfade, gain, NoDeckEffect)
    }

    pub fn preload_planned(
        &mut self,
        source: impl PcmSource<Error = DecodeError> + Send + 'static,
        gain: DeckGain,
        plan: TransitionPlan,
    ) -> Result<(), PlaybackError> {
        self.preload_planned_with_effect(source, gain, plan, NoDeckEffect)
    }

    pub fn preload_next<S>(
        &mut self,
        open: impl FnOnce() -> Result<S, DecodeError>,
        gain: DeckGain,
    ) -> Result<usize, PlaybackError>
    where
        S: PcmSource<Error = DecodeError> + Send + 'static,
    {
        self.preload_next_with_effect(open, gain, NoDeckEffect)
    }
}

impl<E: DeckEffect> DualDeck<E> {
    pub fn with_effect(
        source: impl PcmSource<Error = DecodeError> + Send + 'static,
        sample_rate: NonZeroU32,
        crossfade: Duration,
        gain: DeckGain,
        effect: E,
    ) -> Result<Self, PlaybackError> {
        let fade_frames = crossfade.as_nanos() * u128::from(sample_rate.get()) / 1_000_000_000;
        let fade_frames = usize::try_from(fade_frames)
            .ok()
            .filter(|&frames| frames <= (isize::MAX as usize / size_of::<Frame>()) - BLOCK_FRAMES)
            .ok_or(PlaybackError::InvalidDuration)?;
        Ok(Self {
            sample_rate,
            fade_frames,
            incoming_tail_frames: 0,
            current: Deck::new(Box::new(source), sample_rate, gain, effect)?,
            next: None,
            planned: None,
            staged: None,
            stretched: Vec::new(),
            dj_eq: DjEq::new(sample_rate),
            fallback_reason: Some(FallbackReason::NoAnalysis),
            last_transition: None,
            current_error: None,
            written_frames: 0,
        })
    }

    pub fn effects_mut(&mut self) -> impl Iterator<Item = &mut E> {
        std::iter::once(&mut self.current.effect)
            .chain(self.next.iter_mut().map(|deck| &mut deck.effect))
    }

    /// Set the absolute position of a freshly opened/seeked source.
    pub fn set_start_frame(&mut self, frame: u64) {
        assert_eq!(self.written_frames, 0);
        self.current.position = frame;
    }

    pub fn set_fallback_reason(&mut self, reason: Option<FallbackReason>) {
        self.fallback_reason = reason;
    }

    /// Leave PCM after the overlap for hosts that return to a separate transport.
    pub fn reserve_incoming_tail(&mut self, frames: usize) {
        self.incoming_tail_frames = frames;
    }

    /// The incoming source is already positioned at the start of its cue.
    /// Its complete overlap must be decoded and stretched before committing.
    pub fn preload_planned_with_effect(
        &mut self,
        source: impl PcmSource<Error = DecodeError> + Send + 'static,
        gain: DeckGain,
        plan: TransitionPlan,
        effect: E,
    ) -> Result<(), PlaybackError> {
        self.clear_next()?;
        let window_frames = |window: &std::ops::Range<u64>| {
            window
                .end
                .checked_sub(window.start)
                .filter(|&frames| (2..=32 * u64::from(self.sample_rate.get())).contains(&frames))
                .map(|frames| frames as usize)
                .ok_or(PlaybackError::InvalidWindow)
        };
        let outgoing = window_frames(&plan.outgoing)?;
        let incoming = window_frames(&plan.incoming)?;
        if self.current.position >= plan.outgoing.start || plan.strategy != MixStrategy::Beatmatched
        {
            return Err(PlaybackError::InvalidWindow);
        }
        let mut deck = Deck::new(Box::new(source), self.sample_rate, gain, effect)?;
        let required = incoming.saturating_add(self.incoming_tail_frames.max(1));
        deck.fill_to(required)?;
        if deck.buffered.len() < required {
            return Err(PlaybackError::InvalidWindow);
        }
        let mut window: Vec<_> = deck.buffered.drain(..incoming).collect();
        deck.effect.apply(plan.incoming.start, &mut window);
        self.stretched = stretch_overlap(self.sample_rate, window, outgoing)
            .ok_or(PlaybackError::StretchFailed)?;
        deck.position = plan.incoming.end;
        self.staged = Some(plan);
        self.next = Some(deck);
        Ok(())
    }

    /// Replaces any uncommitted next deck. A failed replacement leaves A
    /// playable and clears the stale candidate so the host can advance normally.
    pub fn preload_next_with_effect<S>(
        &mut self,
        open: impl FnOnce() -> Result<S, DecodeError>,
        gain: DeckGain,
        effect: E,
    ) -> Result<usize, PlaybackError>
    where
        S: PcmSource<Error = DecodeError> + Send + 'static,
    {
        self.clear_next()?;
        let mut deck = Deck::new(Box::new(open()?), self.sample_rate, gain, effect)?;
        deck.fill_to(
            self.fade_frames
                .saturating_add(self.incoming_tail_frames)
                .max(BLOCK_FRAMES),
        )?;
        let count = deck.buffered.len();
        if count == 0 {
            return Err(PlaybackError::EmptyDeck);
        }
        self.next = Some(deck);
        Ok(count)
    }

    /// Cancels the prepared candidate before the first mixed frame.
    pub fn clear_next(&mut self) -> Result<(), PlaybackError> {
        if self.planned.as_ref().is_some_and(|plan| {
            plan.strategy != MixStrategy::Normal && self.current.position > plan.outgoing.start
        }) {
            return Err(PlaybackError::TransitionInProgress);
        }
        self.planned = None;
        self.staged = None;
        self.stretched.clear();
        self.next = None;
        Ok(())
    }

    /// Runs on a producer or offline renderer. It may decode, read and allocate.
    /// The caller writes the returned prefix to its sink and owns the app queue.
    pub fn render(&mut self, output: &mut [Frame]) -> usize {
        let mut written = 0;
        for frame in output {
            let Some(rendered) = self.render_frame() else {
                break;
            };
            *frame = rendered;
            written += 1;
        }
        written
    }

    /// An error ends that deck's input. Already buffered PCM is still playable.
    pub fn take_current_error(&mut self) -> Option<PlaybackError> {
        self.current_error.take()
    }

    pub fn take_transition(&mut self) -> Option<CompletedTransition> {
        self.last_transition.take()
    }

    fn render_frame(&mut self) -> Option<Frame> {
        loop {
            if self.planned.is_none() {
                self.prepare_transition();
            }
            if self.planned.as_ref().is_some_and(|plan| {
                plan.strategy != MixStrategy::Normal && self.current.position >= plan.outgoing.start
            }) {
                return Some(self.render_crossfade());
            }

            if let Some(frame) = self.current.pop_frame() {
                self.written_frames += 1;
                return Some(mix(frame, [0.0; 2], [1.0, 0.0]));
            }
            self.next.as_ref()?;
            self.promote_next();
        }
    }

    fn prepare_transition(&mut self) {
        if let Some(plan) = &self.staged {
            let remaining = plan.outgoing.end.saturating_sub(self.current.position);
            let ready = self.current.position >= plan.outgoing.start;
            let target = if ready {
                (remaining as usize).min(BLOCK_FRAMES)
            } else {
                1
            };
            if let Err(error) = self.current.fill_to(target) {
                self.current_error = Some(error);
            }
            if ready && self.current.buffered.len() >= target {
                self.planned = self.staged.take();
            } else if self.current.ended {
                // A stale/truncated outro invalidates the staged plan. The
                // host still has the original A/B queue, so return A's PCM.
                self.staged = None;
                self.next = None;
                self.stretched.clear();
            }
            return;
        }
        // Keeping just the last fade window makes the cue independent of
        // container duration accuracy, including files with unknown length.
        let lookahead = if self.next.is_some() {
            self.fade_frames + 1
        } else {
            1
        };
        if let Err(error) = self.current.fill_to(lookahead) {
            self.current_error = Some(error);
        }
        if self.current.ended {
            self.planned = self.next.as_ref().map(|next| {
                let available = self.current.buffered.len() as u64;
                let requested = if self.current.failed {
                    0
                } else {
                    self.fade_frames as u64
                };
                let mut plan = plan_fallback(
                    self.current.position + available,
                    available,
                    next.buffered
                        .len()
                        .saturating_sub(self.incoming_tail_frames) as u64,
                    requested,
                );
                if plan.strategy == MixStrategy::SmartCrossfade {
                    plan.fallback_reason = self.fallback_reason;
                }
                plan
            });
        }
    }

    fn render_crossfade(&mut self) -> Frame {
        let plan = self.planned.as_ref().expect("crossfade plan");
        let elapsed = self.current.position - plan.outgoing.start;
        let duration = plan.outgoing.end - plan.outgoing.start;
        let next = self.next.as_mut().expect("preloaded incoming deck");
        let outgoing = if plan.strategy == MixStrategy::Beatmatched {
            if let Err(error) = self.current.fill_to(1) {
                self.current_error = Some(error);
            }
            self.current.pop_frame().unwrap_or_else(|| {
                self.current.position += 1;
                [0.0; 2]
            })
        } else {
            self.current.pop_frame().expect("buffered outgoing frame")
        };
        let frame = if plan.strategy == MixStrategy::Beatmatched {
            let incoming = next.eq.process(self.stretched[elapsed as usize]);
            self.dj_eq.process(
                outgoing,
                incoming,
                elapsed,
                duration,
                plan.bass_swap,
                plan.attenuate_mids,
            )
        } else {
            let incoming = next.pop_frame().expect("buffered incoming frame");
            mix(outgoing, incoming, equal_power(elapsed, duration))
        };
        self.written_frames += 1;
        if elapsed + 1 == duration {
            self.promote_next();
        }
        frame
    }

    fn promote_next(&mut self) {
        let plan = self.planned.take().expect("planned handoff");
        self.current = self.next.take().expect("preloaded incoming deck");
        let output_handoff_frame = self.written_frames;
        let output_start_frame = output_handoff_frame - (plan.outgoing.end - plan.outgoing.start);
        self.stretched.clear();
        self.last_transition = Some(CompletedTransition {
            plan,
            output_start_frame,
            output_handoff_frame,
        });
    }
}
