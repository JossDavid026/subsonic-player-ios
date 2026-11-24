use automix_codec::{PcmFile, Quality, Result, transcode};
use automix_core::{Frame, PcmSource};
use automix_decode::Decoder;
use std::{f32::consts::TAU, fs, io::Write, num::NonZeroU32, path::Path, time::SystemTime};

const RATE: u32 = 48_000;
const SECONDS: u32 = 7;
const FRAMES: usize = (RATE * SECONDS) as usize + 241;

fn fixture(path: &Path, channels: u16) -> Result<()> {
    let mut file = fs::File::create(path)?;
    let length = (FRAMES * usize::from(channels) * 2) as u32;
    file.write_all(b"RIFF")?;
    file.write_all(&(36 + length).to_le_bytes())?;
    file.write_all(b"WAVEfmt ")?;
    file.write_all(&16_u32.to_le_bytes())?;
    file.write_all(&1_u16.to_le_bytes())?;
    file.write_all(&channels.to_le_bytes())?;
    file.write_all(&RATE.to_le_bytes())?;
    file.write_all(&(RATE * u32::from(channels) * 2).to_le_bytes())?;
    file.write_all(&(channels * 2).to_le_bytes())?;
    file.write_all(&16_u16.to_le_bytes())?;
    file.write_all(b"data")?;
    file.write_all(&length.to_le_bytes())?;
    let mut file = std::io::BufWriter::new(file);
    for index in 0..FRAMES {
        let time = index as f32 / RATE as f32;
        let fade = (time * 20.0).min(1.0);
        for channel in 0..channels {
            let frequency = 440.0 + f32::from(channel) * 220.0;
            let sample = (0.4 * (TAU * frequency * time).sin()
                + 0.1 * (TAU * frequency * 2.0 * time).sin())
                * fade;
            file.write_all(&((sample * 32_768.0).round() as i16).to_le_bytes())?;
        }
    }
    file.flush()?;
    Ok(())
}

fn pcm(path: &Path) -> Result<Vec<Frame>> {
    let mut decoder = Decoder::open(path)?;
    let mut buffer = [[0.0; 2]; 4096];
    let mut decoded = Vec::new();
    loop {
        let count = decoder.read_frames(&mut buffer)?;
        if count == 0 {
            return Ok(decoded);
        }
        decoded.extend_from_slice(&buffer[..count]);
    }
}

fn snr(original: &[Frame], decoded: &[Frame]) -> f64 {
    let (signal, noise) = original
        .as_flattened()
        .iter()
        .zip(decoded.as_flattened())
        .fold((0.0_f64, 0.0_f64), |(signal, noise), (&a, &b)| {
            (
                signal + f64::from(a).powi(2),
                noise + f64::from(a - b).powi(2),
            )
        });
    10.0 * (signal / noise).log10()
}

#[test]
fn streams_flac_and_both_opus_bitrates_then_reopens_and_seeks() -> Result<()> {
    let unique = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)?
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("subsonic-audio-quality-{unique}"));
    fs::create_dir(&directory)?;
    let result = (|| {
        for channels in [1, 2] {
            let input = directory.join("song.wav");
            fixture(&input, channels)?;
            let original = pcm(&input)?;
            let mut last_size = u64::MAX;
            for (quality, bitrate) in [
                (Quality::Flac, 0),
                (Quality::Opus192, 192),
                (Quality::Opus128, 128),
            ] {
                let output = directory.join(format!("song.{}", quality.extension()));
                transcode(&input, &output, quality)?;
                let decoded = pcm(&output)?;
                assert_eq!(decoded.len(), original.len(), "{quality:?} duration");
                assert_eq!(Decoder::open(&output)?.input_channels(), channels as usize);
                if bitrate == 0 {
                    assert_eq!(original, decoded);
                    assert!(fs::metadata(&output)?.len() < fs::metadata(&input)?.len());
                } else {
                    let size = fs::metadata(&output)?.len();
                    let expected = (FRAMES as f64 / RATE as f64) * f64::from(bitrate) * 125.0;
                    assert!(
                        (size as f64 / expected - 1.0).abs() < 0.025,
                        "{size} vs {expected}"
                    );
                    assert!(size < last_size);
                    last_size = size;
                    assert!(
                        snr(&original, &decoded) > 22.0,
                        "{quality:?} {:.2} dB",
                        snr(&original, &decoded)
                    );
                }

                let mut file = PcmFile::open(&output, NonZeroU32::new(RATE).unwrap())?;
                for start in [280_399, 61_255, 0, 190_012] {
                    let mut sought = [[0.0; 2]; 1024];
                    file.read_at(start, &mut sought)?;
                    assert!(
                        snr(&decoded[start..start + sought.len()], &sought) > 28.0,
                        "{quality:?} seek at {start}"
                    );
                }
                if bitrate > 0 {
                    let offline = directory.join("offline.flac");
                    transcode(&output, &offline, Quality::Flac)?;
                    assert!(snr(&decoded, &pcm(&offline)?) > 100.0);
                }
            }
        }
        Ok(())
    })();
    fs::remove_dir_all(directory)?;
    result
}
