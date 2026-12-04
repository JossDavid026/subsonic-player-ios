//! Streaming local audio encoding shared by downloads and the stem cache.
mod flac;
mod opus;

use automix_core::{Frame, PcmSource};
use automix_decode::{DecodeError, Decoder};
use automix_playback::RateConverter;
use std::{error::Error, num::NonZeroU32, path::Path};

pub type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Quality {
    Flac,
    Opus192,
    Opus128,
}

impl Quality {
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "flac" => Ok(Self::Flac),
            "opus192" => Ok(Self::Opus192),
            "opus128" => Ok(Self::Opus128),
            _ => Err("Formato de audio inválido".into()),
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Flac => "flac",
            Self::Opus192 => "opus192",
            Self::Opus128 => "opus128",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Flac => "flac",
            _ => "opus",
        }
    }
}

pub fn transcode(input: &Path, output: &Path, quality: Quality) -> Result<()> {
    let mut decoder = Decoder::open(input)?;
    let channels = decoder.input_channels();
    encode(&mut decoder, output, quality, channels, 1.0, || Ok(()))
}

/// Encodes one stream in bounded memory. A scale below unity keeps headroom for
/// separated stems whose peaks can exceed the original mix's full scale.
pub fn encode(
    source: &mut dyn PcmSource<Error = DecodeError>,
    output: &Path,
    quality: Quality,
    channels: usize,
    scale: f32,
    check: impl Fn() -> Result<()>,
) -> Result<()> {
    match quality {
        Quality::Flac => flac::write(source, output, channels, scale, check),
        Quality::Opus192 => opus::write(source, output, channels, scale, 192_000, check),
        Quality::Opus128 => opus::write(source, output, channels, scale, 128_000, check),
    }
}

fn read_block(
    source: &mut dyn PcmSource<Error = DecodeError>,
    mut converter: Option<&mut RateConverter>,
    block: &mut [Frame],
) -> Result<usize> {
    let mut filled = 0;
    while filled < block.len() {
        let count = match &mut converter {
            Some(converter) => converter.read_frames(source, &mut block[filled..])?,
            None => source.read_frames(&mut block[filled..])?,
        };
        if count == 0 {
            break;
        }
        filled += count;
    }
    Ok(filled)
}

/// Seekable PCM on a fixed sample clock, with pre-roll for Opus and the
/// resampler. Consecutive windows reuse the same streaming decoder.
pub struct PcmFile {
    decoder: Decoder,
    rate: NonZeroU32,
    converter: Option<RateConverter>,
    position: usize,
}

impl PcmFile {
    pub fn open(path: &Path, rate: NonZeroU32) -> Result<Self> {
        let decoder = Decoder::open(path)?;
        let converter = (decoder.sample_rate() != rate)
            .then(|| RateConverter::new(decoder.sample_rate(), rate))
            .transpose()?;
        Ok(Self {
            decoder,
            rate,
            converter,
            position: 0,
        })
    }

    pub fn read_at(&mut self, position: usize, output: &mut [Frame]) -> Result<()> {
        if position != self.position {
            let rate = self.rate.get() as usize;
            let interval = rate / 100;
            // Start on a 10 ms boundary so the source and target clocks align.
            let start = position.saturating_sub(rate / 4);
            let start = start - start % interval;
            self.decoder.seek_to(start as f64 / rate as f64)?;
            if self.converter.is_some() {
                self.converter = Some(RateConverter::new(self.decoder.sample_rate(), self.rate)?);
            }
            let mut skip = position - start;
            let mut scratch = [[0.0; 2]; 1024];
            while skip > 0 {
                let count = skip.min(scratch.len());
                if read_block(
                    &mut self.decoder,
                    self.converter.as_mut(),
                    &mut scratch[..count],
                )? != count
                {
                    return Err("No se pudo localizar la muestra de audio".into());
                }
                skip -= count;
            }
        }
        let count = read_block(&mut self.decoder, self.converter.as_mut(), output)?;
        // Two integer rate conversions can round the end by one sample.
        if output.len() - count > 2 {
            return Err("El archivo de audio termina antes de lo esperado".into());
        }
        output[count..].fill([0.0; 2]);
        self.position = position + output.len();
        Ok(())
    }
}
