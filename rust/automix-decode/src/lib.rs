//! Local Symphonia decoding. Retains only one converted audio packet at a time.

use automix_core::{Frame, PcmSource};
use std::error::Error;
use std::fmt;
use std::fs::File;
use std::num::NonZeroU32;
use std::path::Path;
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::{Time, TimeBase};
use symphonia::default::get_probe;

#[cfg(feature = "opus")]
fn audio_codecs() -> &'static symphonia::core::codecs::registry::CodecRegistry {
    use symphonia::core::codecs::registry::CodecRegistry;
    static CODECS: std::sync::OnceLock<CodecRegistry> = std::sync::OnceLock::new();
    CODECS.get_or_init(|| {
        let mut registry = CodecRegistry::new();
        symphonia::default::register_enabled_codecs(&mut registry);
        registry.register_audio_decoder::<symphonia_adapter_libopus::OpusDecoder>();
        registry
    })
}

#[cfg(not(feature = "opus"))]
fn audio_codecs() -> &'static symphonia::core::codecs::registry::CodecRegistry {
    symphonia::default::get_codecs()
}

#[derive(Debug)]
pub enum DecodeError {
    Open(std::io::Error),
    Media(SymphoniaError),
    NoAudioTrack,
    EmptyAudio,
    InvalidSeek,
    InvalidRate,
    UnsupportedChannels(usize),
    FormatChanged,
}

impl fmt::Display for DecodeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Open(error) => write!(formatter, "cannot open local audio: {error}"),
            Self::Media(error) => write!(formatter, "cannot decode audio: {error}"),
            Self::NoAudioTrack => formatter.write_str("no audio track"),
            Self::EmptyAudio => formatter.write_str("no playable audio frames"),
            Self::InvalidSeek => formatter.write_str("audio timestamp could not be reached"),
            Self::InvalidRate => formatter.write_str("invalid sample rate"),
            Self::UnsupportedChannels(count) => {
                write!(formatter, "unsupported channel count: {count}")
            }
            Self::FormatChanged => formatter.write_str("PCM format changed during decoding"),
        }
    }
}

impl Error for DecodeError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Open(error) => Some(error),
            Self::Media(error) => Some(error),
            _ => None,
        }
    }
}

impl From<SymphoniaError> for DecodeError {
    fn from(error: SymphoniaError) -> Self {
        Self::Media(error)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct SourceFormat {
    rate: NonZeroU32,
    channels: usize,
}

pub struct Decoder {
    reader: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track_id: u32,
    format: SourceFormat,
    time_base: Option<TimeBase>,
    estimated_frames: Option<u64>,
    seek_delay: f64,
    packet: Vec<f32>,
    cursor: usize,
    ended: bool,
}

impl Decoder {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, DecodeError> {
        let path = path.as_ref();
        let file = File::open(path).map_err(DecodeError::Open)?;
        Self::from_source(file, path.extension().and_then(|ext| ext.to_str()))
    }

    /// Also accepts an already-open local file descriptor when provided as a File.
    pub fn from_source(
        source: impl MediaSource + 'static,
        extension: Option<&str>,
    ) -> Result<Self, DecodeError> {
        let mut hint = Hint::new();
        if let Some(extension) = extension {
            hint.with_extension(extension);
        }
        let stream = MediaSourceStream::new(Box::new(source), Default::default());
        let mut reader = get_probe().probe(
            &hint,
            stream,
            FormatOptions::default(),
            MetadataOptions::default(),
        )?;
        let track = reader
            .default_track(TrackType::Audio)
            .ok_or(DecodeError::NoAudioTrack)?;
        let parameters = track
            .codec_params
            .as_ref()
            .and_then(|params| params.audio())
            .ok_or(DecodeError::NoAudioTrack)?;
        let track_id = track.id;
        let time_base = track.time_base;
        let num_frames = track.num_frames;
        // The Opus adapter drops the encoder delay during its first decode,
        // while the Ogg demuxer seeks on the untrimmed granule clock.
        let seek_delay =
            if parameters.codec == symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS {
                f64::from(track.delay.unwrap_or_default()) / 48_000.0
            } else {
                0.0
            };
        let duration = time_base
            .zip(track.duration)
            .and_then(|(base, duration)| base.calc_duration(duration));
        let mut decoder = audio_codecs()
            .make_audio_decoder(parameters, &AudioDecoderOptions::default().gapless(true))?;

        let mut packet = Vec::new();
        let format = read_packet(&mut *reader, &mut *decoder, track_id, &mut packet)?
            .ok_or(DecodeError::EmptyAudio)?;
        Ok(Self {
            reader,
            decoder,
            track_id,
            format,
            time_base,
            estimated_frames: num_frames.or_else(|| {
                duration.map(|time| (time.as_secs_f64() * f64::from(format.rate.get())) as u64)
            }),
            seek_delay,
            packet,
            cursor: 0,
            ended: false,
        })
    }

    pub fn estimated_frames(&self) -> Option<u64> {
        self.estimated_frames.filter(|&frames| frames > 0)
    }

    /// Positions a freshly opened decoder on its local sample clock.
    pub fn seek_to(&mut self, seconds: f64) -> Result<(), DecodeError> {
        let time =
            Time::try_from_secs_f64(seconds + self.seek_delay).ok_or(DecodeError::InvalidSeek)?;
        let base = self.time_base.ok_or(DecodeError::InvalidSeek)?;
        let seek = self.reader.seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time,
                track_id: Some(self.track_id),
            },
        )?;
        let delta = seek.required_ts.get() - seek.actual_ts.get();
        let frames = delta as f64 * f64::from(base) * f64::from(self.format.rate.get());
        if !(0.0..u64::MAX as f64).contains(&frames) {
            return Err(DecodeError::InvalidSeek);
        }
        self.decoder.reset();
        self.packet.clear();
        self.cursor = 0;
        self.ended = false;
        self.discard_frames(frames.round() as u64)
    }

    pub fn discard_frames(&mut self, mut frames: u64) -> Result<(), DecodeError> {
        let mut scratch = [[0.0; 2]; 1024];
        while frames != 0 {
            let count = frames.min(scratch.len() as u64) as usize;
            let consumed = self.read_frames(&mut scratch[..count])?;
            if consumed == 0 {
                return Err(DecodeError::InvalidSeek);
            }
            frames -= consumed as u64;
        }
        Ok(())
    }

    pub fn input_channels(&self) -> usize {
        self.format.channels
    }
}

impl PcmSource for Decoder {
    type Error = DecodeError;

    fn sample_rate(&self) -> NonZeroU32 {
        self.format.rate
    }

    fn read_frames(&mut self, output: &mut [Frame]) -> Result<usize, DecodeError> {
        if output.is_empty() || self.ended {
            return Ok(0);
        }
        if self.cursor == self.packet.len() {
            self.ended = true;
            let Some(format) = read_packet(
                &mut *self.reader,
                &mut *self.decoder,
                self.track_id,
                &mut self.packet,
            )?
            else {
                return Ok(0);
            };
            if format != self.format {
                return Err(DecodeError::FormatChanged);
            }
            self.cursor = 0;
            self.ended = false;
        }

        let channels = self.format.channels;
        let frames = output
            .len()
            .min((self.packet.len() - self.cursor) / channels);
        let end = self.cursor + frames * channels;
        let samples = self.packet[self.cursor..end].chunks_exact(channels);
        for (frame, sample) in output.iter_mut().zip(samples) {
            *frame = [sample[0], sample[channels - 1]];
        }
        self.cursor = end;
        Ok(frames)
    }
}

fn read_packet(
    reader: &mut dyn FormatReader,
    decoder: &mut dyn AudioDecoder,
    track_id: u32,
    samples: &mut Vec<f32>,
) -> Result<Option<SourceFormat>, DecodeError> {
    while let Some(packet) = reader.next_packet()? {
        let mut metadata = reader.metadata();
        while !metadata.is_latest() {
            metadata.pop();
        }
        if packet.track_id != track_id {
            continue;
        }
        let pcm = decoder.decode(&packet)?;
        if pcm.is_empty() {
            continue;
        }
        let channels = pcm.spec().channels().count();
        if !(1..=2).contains(&channels) {
            return Err(DecodeError::UnsupportedChannels(channels));
        }
        let rate = NonZeroU32::new(pcm.spec().rate()).ok_or(DecodeError::InvalidRate)?;
        pcm.copy_to_vec_interleaved(samples);
        return Ok(Some(SourceFormat { rate, channels }));
    }
    Ok(None)
}
