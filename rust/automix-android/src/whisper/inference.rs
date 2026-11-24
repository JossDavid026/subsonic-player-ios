use super::{Control, MODEL_BYTES, MODEL_SHA, RATE, Result, check, seconds};
use automix_store::Fingerprint;
use serde::{Deserialize, Serialize};
use std::ffi::{CStr, c_char, c_void};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::ptr::{self, NonNull};

type AbortCallback = extern "C" fn(*mut c_void) -> bool;
type ProgressCallback = extern "C" fn(*mut c_void, i32);
type SegmentCallback = extern "C" fn(*mut c_void, *const c_char, i64, i64, f32);
type TokenCallback = extern "C" fn(*mut c_void, *const c_char, i64, i64, f32, f32);

unsafe extern "C" {
    fn subsonic_whisper_open(bytes: *mut c_void, size: usize) -> *mut c_void;
    fn subsonic_whisper_close(whisper: *mut c_void);
    fn subsonic_whisper_run(
        whisper: *mut c_void,
        samples: *const f32,
        count: i32,
        threads: i32,
        user: *mut c_void,
        abort: AbortCallback,
        progress: ProgressCallback,
        segment: SegmentCallback,
        token: TokenCallback,
        language: *mut *const c_char,
    ) -> i32;
}

pub(super) struct ModelBytes(Vec<u8>);

impl ModelBytes {
    pub(super) fn verify(path: &Path, control: &dyn Control) -> Result<Self> {
        let file = File::open(path)?;
        if file.metadata()?.len() != MODEL_BYTES {
            return Err("El tamaño de Whisper Tiny Q5_1 no coincide".into());
        }
        let mut file = file.take(MODEL_BYTES + 1);
        let mut model = Vec::with_capacity(MODEL_BYTES as usize);
        let mut block = [0_u8; 64 * 1024];
        loop {
            check(control)?;
            let count = file.read(&mut block)?;
            if count == 0 {
                break;
            }
            model.extend_from_slice(&block[..count]);
        }
        let fingerprint = Fingerprint::read_progress(model.as_slice(), |_| check(control))?;
        if fingerprint.bytes != MODEL_BYTES || fingerprint.sha256 != MODEL_SHA {
            return Err("La huella de Whisper Tiny Q5_1 no coincide".into());
        }
        Ok(Self(model))
    }
}

pub(super) struct Model(NonNull<c_void>);

impl Model {
    pub(super) fn load(ModelBytes(mut model): ModelBytes, control: &dyn Control) -> Result<Self> {
        let context = unsafe { subsonic_whisper_open(model.as_mut_ptr().cast(), model.len()) };
        let loaded = Self(NonNull::new(context).ok_or("No se pudo cargar Whisper Tiny Q5_1")?);
        check(control)?;
        Ok(loaded)
    }

    pub(super) fn infer(
        &mut self,
        samples: &[f32],
        context_start: u64,
        start: u64,
        end: u64,
        control: &dyn Control,
        report: &dyn Fn(i32),
    ) -> Result<(Option<String>, Vec<Observation>)> {
        let threads = std::thread::available_parallelism().map_or(1, |count| count.get().min(3));
        let mut context = Inference {
            control,
            report,
            segments: Vec::new(),
        };
        let mut language = ptr::null();
        let status = unsafe {
            subsonic_whisper_run(
                self.0.as_ptr(),
                samples.as_ptr(),
                samples.len().try_into()?,
                threads as i32,
                ptr::from_mut(&mut context).cast(),
                abort,
                progress,
                segment,
                token,
                &mut language,
            )
        };
        check(control)?;
        if status != 0 {
            return Err(format!("Whisper no completó la ventana ({status})").into());
        }
        let language = (!language.is_null() && !context.segments.is_empty()).then(|| {
            unsafe { CStr::from_ptr(language) }
                .to_string_lossy()
                .into_owned()
        });
        let clock = WindowClock {
            offset: context_start,
            start,
            end,
            limit: context_start + samples.len() as u64,
        };
        let observations = context
            .segments
            .into_iter()
            .flat_map(|segment| segment.observations(&clock, language_uses_spacing(&language)))
            .collect();
        Ok((language, observations))
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        unsafe { subsonic_whisper_close(self.0.as_ptr()) };
    }
}

fn language_uses_spacing(language: &Option<String>) -> bool {
    !matches!(
        language.as_deref(),
        Some("zh" | "ja" | "th" | "lo" | "my" | "km")
    )
}

struct Inference<'a> {
    control: &'a dyn Control,
    report: &'a dyn Fn(i32),
    segments: Vec<Segment>,
}

extern "C" fn abort(user: *mut c_void) -> bool {
    let context = unsafe { &*user.cast::<Inference<'_>>() };
    context.control.should_abort()
}

extern "C" fn progress(user: *mut c_void, percent: i32) {
    let context = unsafe { &*user.cast::<Inference<'_>>() };
    (context.report)(percent);
}

extern "C" fn segment(
    user: *mut c_void,
    text: *const c_char,
    start: i64,
    end: i64,
    confidence: f32,
) {
    let context = unsafe { &mut *user.cast::<Inference<'_>>() };
    let text = unsafe { CStr::from_ptr(text) }
        .to_string_lossy()
        .into_owned();
    context.segments.push(Segment {
        text,
        start,
        end,
        confidence,
        tokens: Vec::new(),
    });
}

extern "C" fn token(
    user: *mut c_void,
    text: *const c_char,
    start: i64,
    end: i64,
    text_confidence: f32,
    time_confidence: f32,
) {
    let context = unsafe { &mut *user.cast::<Inference<'_>>() };
    if let Some(segment) = context.segments.last_mut() {
        let text = unsafe { CStr::from_ptr(text) }.to_bytes().to_vec();
        segment.tokens.push(Token {
            text,
            start,
            end,
            text_confidence,
            time_confidence,
        });
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Segment,
    Word,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Observation {
    kind: Kind,
    text: String,
    pub(super) start_seconds: f64,
    end_seconds: f64,
    pub(super) text_confidence: f32,
    pub(super) time_confidence: f32,
}

impl Observation {
    pub(super) fn duplicates(&self, next: &Self) -> bool {
        let overlap =
            self.end_seconds.min(next.end_seconds) - self.start_seconds.max(next.start_seconds);
        let combined =
            self.end_seconds.max(next.end_seconds) - self.start_seconds.min(next.start_seconds);
        self.kind == next.kind
            && overlap > 0.0
            && overlap >= combined * 0.35
            && self.text.to_lowercase() == next.text.to_lowercase()
    }
}

struct WindowClock {
    offset: u64,
    start: u64,
    end: u64,
    limit: u64,
}

impl WindowClock {
    fn observation(
        &self,
        kind: Kind,
        text: &str,
        from: i64,
        to: i64,
        text_confidence: f32,
        time_confidence: f32,
    ) -> Option<Observation> {
        let text = text.trim();
        if text.is_empty() || text.contains(char::REPLACEMENT_CHARACTER) || from < 0 || to <= from {
            return None;
        }
        // Whisper timestamps are in centiseconds. Keep only the window owning
        // the midpoint, so rolling context does not get published twice.
        let start = (self.offset + (from as u64).saturating_mul(u64::from(RATE.get()) / 100))
            .min(self.limit);
        let end =
            (self.offset + (to as u64).saturating_mul(u64::from(RATE.get()) / 100)).min(self.limit);
        let midpoint = start + (end - start) / 2;
        if end <= start || !(self.start..self.end).contains(&midpoint) {
            return None;
        }
        Some(Observation {
            kind,
            text: text.into(),
            start_seconds: seconds(start),
            end_seconds: seconds(end),
            time_confidence: time_confidence.clamp(0.0, 1.0),
            text_confidence: text_confidence.clamp(0.0, 1.0),
        })
    }
}

struct Segment {
    text: String,
    start: i64,
    end: i64,
    confidence: f32,
    tokens: Vec<Token>,
}

impl Segment {
    fn observations(self, clock: &WindowClock, words: bool) -> Vec<Observation> {
        let mut notes = Vec::new();
        if let Some(segment) = clock.observation(
            Kind::Segment,
            &self.text,
            self.start,
            self.end,
            self.confidence,
            0.48,
        ) {
            notes.push(segment);
        }
        if !words {
            return notes;
        }
        let mut pieces = Vec::new();
        for token in self.tokens {
            if token.text.first().is_some_and(u8::is_ascii_whitespace) {
                notes.extend(word(clock, &pieces, self.start, self.end));
                pieces.clear();
            }
            pieces.push(token);
        }
        notes.extend(word(clock, &pieces, self.start, self.end));
        notes
    }
}

struct Token {
    text: Vec<u8>,
    start: i64,
    end: i64,
    text_confidence: f32,
    time_confidence: f32,
}

fn word(
    clock: &WindowClock,
    pieces: &[Token],
    segment_start: i64,
    segment_end: i64,
) -> Option<Observation> {
    let bytes: Vec<u8> = pieces
        .iter()
        .flat_map(|piece| piece.text.iter().copied())
        .collect();
    let text = std::str::from_utf8(&bytes).ok()?;
    if !text.chars().any(char::is_alphanumeric) || text.split_whitespace().count() != 1 {
        return None;
    }
    let from = pieces
        .iter()
        .filter(|piece| piece.start >= segment_start)
        .map(|piece| piece.start)
        .min()?;
    let to = pieces
        .iter()
        .filter(|piece| piece.end <= segment_end)
        .map(|piece| piece.end)
        .max()?;
    let text_score = pieces
        .iter()
        .map(|piece| piece.text_confidence)
        .sum::<f32>()
        / pieces.len() as f32;
    let time_score = pieces
        .iter()
        .map(|piece| piece.time_confidence)
        .fold(0.0, f32::max);
    // Experimental token timing can be interpolated even for clear words.
    let time_confidence = 0.40 + 0.40 * time_score.clamp(0.0, 1.0).sqrt();
    clock.observation(Kind::Word, text, from, to, text_score, time_confidence)
}
