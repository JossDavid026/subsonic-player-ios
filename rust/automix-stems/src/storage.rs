use super::{Audio, Result, atomic_write, chunk_path, chunks};
use crate::mix::StemReader;
use crate::scnet::RATE;
use automix_codec::{PcmFile, Quality};
use automix_core::{Frame, PcmSource};
use automix_decode::DecodeError;
use serde::{Deserialize, Serialize};
use std::{fs, num::NonZeroU32, path::Path};

const MANIFEST: &str = "storage.json";
pub(crate) const HEADROOM: f32 = 4.0;

#[derive(Deserialize, Serialize)]
pub(crate) struct Storage {
    pub quality: String,
    pub frames: usize,
}

impl Storage {
    pub fn read(directory: &Path) -> Result<Self> {
        Ok(serde_json::from_reader(fs::File::open(
            directory.join(MANIFEST),
        )?)?)
    }

    pub fn audio(&self) -> Audio {
        Audio {
            frames: self.frames,
            mean: 0.0,
            deviation: 0.0,
        }
    }

    pub fn track_name(quality: Quality, channel: usize) -> String {
        format!(
            "{}-{}.{}",
            quality.key(),
            ["drums", "bass", "other", "vocals"][channel],
            quality.extension()
        )
    }

    pub fn complete(&self, directory: &Path) -> bool {
        Quality::parse(&self.quality).is_ok_and(|quality| {
            (0..4).all(|channel| {
                directory
                    .join(Self::track_name(quality, channel))
                    .metadata()
                    .is_ok_and(|file| file.len() > 0)
            })
        })
    }
}

struct StemChannel {
    reader: ChannelReader,
    length: usize,
    position: usize,
    channel: usize,
}

enum ChannelReader {
    Raw(Box<StemReader>),
    Stored(PcmFile),
}

impl PcmSource for StemChannel {
    type Error = DecodeError;

    fn sample_rate(&self) -> NonZeroU32 {
        NonZeroU32::new(RATE).unwrap()
    }

    fn read_frames(&mut self, output: &mut [Frame]) -> std::result::Result<usize, DecodeError> {
        let count = output.len().min(self.length - self.position);
        let error = |error| DecodeError::Open(std::io::Error::other(error));
        match &mut self.reader {
            ChannelReader::Stored(reader) if count > 0 => {
                reader
                    .read_at(self.position, &mut output[..count])
                    .map_err(error)?;
                for sample in output[..count].as_flattened_mut() {
                    *sample *= HEADROOM;
                }
            }
            ChannelReader::Stored(_) => {}
            ChannelReader::Raw(reader) => {
                for (index, frame) in output[..count].iter_mut().enumerate() {
                    let stems = reader.stems_at(self.position + index).map_err(error)?;
                    *frame = [stems[self.channel * 2], stems[self.channel * 2 + 1]];
                }
            }
        }
        self.position += count;
        Ok(count)
    }
}

/// Publish all four tracks as a unit. Interrupted conversions leave the
/// previous set and any inference checkpoints usable.
pub(crate) fn store(
    directory: &Path,
    audio: &Audio,
    quality: Quality,
    check: impl Fn() -> Result<()>,
    mut progress: impl FnMut(u64, u64),
) -> Result<()> {
    let previous = Storage::read(directory)
        .ok()
        .filter(|stored| stored.complete(directory));
    if previous
        .as_ref()
        .is_some_and(|stored| stored.quality == quality.key())
    {
        clean_replaced_files(directory, audio.frames, quality);
        return Ok(());
    }
    let result = (|| {
        for channel in 0..4 {
            check()?;
            progress(channel as u64, 4);
            let reader = if let Some(previous) = &previous {
                let path = directory.join(Storage::track_name(
                    Quality::parse(&previous.quality)?,
                    channel,
                ));
                ChannelReader::Stored(PcmFile::open(&path, NonZeroU32::new(RATE).unwrap())?)
            } else {
                ChannelReader::Raw(Box::new(StemReader::open_tracks(directory)?))
            };
            let mut source = StemChannel {
                reader,
                length: audio.frames,
                position: 0,
                channel,
            };
            let target = directory.join(Storage::track_name(quality, channel));
            let temporary = target.with_extension("part");
            let result =
                automix_codec::encode(&mut source, &temporary, quality, 2, 1.0 / HEADROOM, &check)
                    .and_then(|()| Ok(fs::rename(&temporary, target)?));
            if result.is_err() {
                let _ = fs::remove_file(&temporary);
            }
            result?;
        }
        check()?;
        atomic_write(&directory.join(MANIFEST), |writer| {
            serde_json::to_writer(
                writer,
                &Storage {
                    quality: quality.key().into(),
                    frames: audio.frames,
                },
            )?;
            Ok(())
        })?;
        Ok(())
    })();
    if result.is_err() {
        remove_tracks(directory, quality);
        return result;
    }
    clean_replaced_files(directory, audio.frames, quality);
    progress(4, 4);
    Ok(())
}

fn clean_replaced_files(directory: &Path, frames: usize, quality: Quality) {
    for old in [Quality::Flac, Quality::Opus192, Quality::Opus128] {
        if old != quality {
            remove_tracks(directory, old);
        }
    }
    for index in 0..chunks(frames) {
        let _ = fs::remove_file(chunk_path(directory, index));
    }
    let _ = fs::remove_file(directory.join("source.f32"));
    let _ = fs::remove_file(directory.join("audio.json"));
}

fn remove_tracks(directory: &Path, quality: Quality) {
    for channel in 0..4 {
        let target = directory.join(Storage::track_name(quality, channel));
        let _ = fs::remove_file(target.with_extension("part"));
        let _ = fs::remove_file(target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mix::StemMix;
    use crate::scnet::{CHUNK, STEP};
    use std::{f32::consts::TAU, io::Write, time::SystemTime};

    fn frame(index: usize, channel: usize) -> Frame {
        let time = index as f32 / RATE as f32;
        let fade = (time * 20.0).min(1.0);
        let pitch = 140.0 + channel as f32 * 105.0;
        [
            (time * TAU * pitch).sin() * 0.15 * fade,
            (time * TAU * (pitch + 30.0)).sin() * 0.10 * fade,
        ]
    }

    #[test]
    fn converts_existing_blocks_to_four_seekable_tracks_and_releases_previous_storage() -> Result<()>
    {
        let unique = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("subsonic-stem-quality-{unique}"));
        fs::create_dir(&directory)?;
        let result = (|| {
            let frames = CHUNK + 8_983;
            let audio = Audio {
                frames,
                mean: 0.0,
                deviation: 1.0,
            };
            fs::write(directory.join("audio.json"), serde_json::to_vec(&audio)?)?;
            let original = vec![[0.0_f32; 2]; frames];
            fs::write(
                directory.join("source.f32"),
                bytemuck::cast_slice(&original),
            )?;
            for chunk in 0..chunks(frames) {
                let start = chunk * STEP;
                let len = (frames - start).min(CHUNK);
                let mut writer =
                    std::io::BufWriter::new(fs::File::create(chunk_path(&directory, chunk))?);
                for index in start..start + len {
                    let stems = std::array::from_fn::<_, 4, _>(|channel| frame(index, channel));
                    writer.write_all(bytemuck::cast_slice(&stems))?;
                }
            }
            let wave = directory.join("original.wav");
            let mut wav = hound::WavWriter::create(
                &wave,
                hound::WavSpec {
                    channels: 2,
                    sample_rate: RATE,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                },
            )?;
            for _ in 0..frames * 2 {
                wav.write_sample(0_i16)?;
            }
            wav.finalize()?;
            let check_failed = store(
                &directory,
                &audio,
                Quality::Opus128,
                || Err("interrupted".into()),
                |_, _| {},
            );
            assert!(check_failed.is_err());
            assert!(chunk_path(&directory, 0).is_file());
            let mix = StemMix::new([0, 0, 0, 0], 8)?;

            for (quality, kbps) in [
                (Quality::Flac, 0),
                (Quality::Opus192, 192),
                (Quality::Opus128, 128),
            ] {
                store(&directory, &audio, quality, || Ok(()), |_, _| {})?;
                let stored = Storage::read(&directory)?;
                assert_eq!(stored.quality, quality.key());
                assert_eq!(stored.frames, frames);
                assert!(stored.complete(&directory));
                assert!(!directory.join("source.f32").exists());
                assert!(!chunk_path(&directory, 0).exists());
                let sizes = (0..4)
                    .map(|channel| {
                        fs::metadata(directory.join(Storage::track_name(quality, channel)))
                            .map(|file| file.len())
                    })
                    .collect::<std::io::Result<Vec<_>>>()?;
                assert_eq!(
                    fs::read_dir(&directory)?.count(),
                    6,
                    "four tracks, manifest and fixture"
                );
                if kbps > 0 {
                    let estimated = frames as f64 / f64::from(RATE) * f64::from(kbps) * 125.0;
                    assert!(
                        sizes
                            .iter()
                            .all(|size| (*size as f64 / estimated - 1.0).abs() < 0.025)
                    );
                }
                let mut reader = StemReader::open_source(&directory, Some(&wave))?;
                for start in [STEP - 20, STEP + 20, RATE as usize, frames - 1_024] {
                    let mut mixed = [[0.0; 2]; 1024];
                    reader.pcm_float(
                        start as u64,
                        NonZeroU32::new(RATE).unwrap(),
                        mix,
                        &mut mixed,
                    )?;
                    let error = mixed
                        .iter()
                        .enumerate()
                        .map(|(offset, actual)| {
                            let expected = frame(start + offset, 3);
                            (actual[0] + expected[0]).powi(2) + (actual[1] + expected[1]).powi(2)
                        })
                        .sum::<f32>()
                        / mixed.len() as f32;
                    assert!(
                        error < if kbps == 0 { 1e-11 } else { 0.0001 },
                        "{quality:?} at {start}: {error}"
                    );
                }
            }
            Ok(())
        })();
        fs::remove_dir_all(directory)?;
        result
    }
}

#[cfg(test)]
mod scnet_tests {
    use super::*;
    use crate::{Control, prepare_with_quality};
    use std::{f32::consts::TAU, num::NonZeroUsize, path::PathBuf, time::SystemTime};

    #[test]
    #[ignore = "requires SUBSONIC_SCNET_MODEL and the ONNX Runtime library with XNNPACK"]
    fn new_scnet_preparation_publishes_selected_opus() -> Result<()> {
        let model = PathBuf::from(std::env::var("SUBSONIC_SCNET_MODEL")?);
        let unique = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("subsonic-stem-inference-{unique}"));
        fs::create_dir(&directory)?;
        let result = (|| {
            let wave = directory.join("song.wav");
            let mut wav = hound::WavWriter::create(
                &wave,
                hound::WavSpec {
                    channels: 2,
                    sample_rate: RATE,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                },
            )?;
            for index in 0..RATE * 3 {
                let time = index as f32 / RATE as f32;
                for frequency in [221.0, 330.0] {
                    let sample =
                        (TAU * time * frequency).sin() * (TAU * time * 2.0).sin() * 9_000.0;
                    wav.write_sample(sample as i16)?;
                }
            }
            wav.finalize()?;
            let control = Control::new()?;
            let cache = directory.join("cache");
            let prepared = prepare_with_quality(
                &wave,
                &cache,
                &model,
                NonZeroUsize::new(2).unwrap(),
                &control,
                usize::MAX,
                Some(Quality::Opus128),
                |_| {},
            )?;
            assert_eq!(prepared.inferred, 1);
            let output = cache.join(&prepared.hash);
            assert_eq!(Storage::read(&output)?.quality, "opus128");
            assert_eq!(fs::read_dir(&output)?.count(), 5);
            let reused = prepare_with_quality(
                &wave,
                &cache,
                Path::new("/missing-model"),
                NonZeroUsize::new(2).unwrap(),
                &control,
                usize::MAX,
                Some(Quality::Flac),
                |_| {},
            )?;
            assert_eq!(reused.inferred, 0);
            assert_eq!(Storage::read(&output)?.quality, "flac");
            assert_eq!(fs::read_dir(&output)?.count(), 5);
            Ok(())
        })();
        fs::remove_dir_all(directory)?;
        result
    }
}

/// Reads isolated vocals from either stored tracks or existing SCNet blocks.
pub struct VocalReader {
    channel: StemChannel,
    format: &'static str,
}

impl VocalReader {
    pub fn open(directory: &Path) -> Result<Self> {
        let (reader, length, format) = if let Ok(storage) = Storage::read(directory) {
            let quality = Quality::parse(&storage.quality)?;
            let path = directory.join(Storage::track_name(quality, 3));
            let pcm = PcmFile::open(&path, NonZeroU32::new(RATE).unwrap())?;
            (ChannelReader::Stored(pcm), storage.frames, quality.key())
        } else {
            let raw = StemReader::open_tracks(directory)?;
            let frames = raw.frame_count();
            (ChannelReader::Raw(Box::new(raw)), frames, "scnet-blocks")
        };
        if length == 0 {
            return Err("El stem vocal está vacío".into());
        }
        Ok(Self {
            channel: StemChannel {
                reader,
                length,
                position: 0,
                channel: 3,
            },
            format,
        })
    }

    pub fn frame_count(&self) -> usize {
        self.channel.length
    }

    pub fn cache_format(&self) -> &'static str {
        self.format
    }
}

impl PcmSource for VocalReader {
    type Error = DecodeError;

    fn sample_rate(&self) -> NonZeroU32 {
        self.channel.sample_rate()
    }

    fn read_frames(&mut self, output: &mut [Frame]) -> std::result::Result<usize, DecodeError> {
        self.channel.read_frames(output)
    }
}
