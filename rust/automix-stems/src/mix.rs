use super::{Control, Result, chunk_path, chunks, read_audio, read_frames};
use crate::scnet::{OVERLAP, RATE, STEP, StemFrame};
use crate::storage::{HEADROOM, Storage};
use automix_codec::{PcmFile, Quality};
use automix_core::Frame;
use std::fs::{self, File};
use std::io::{BufWriter, Seek, SeekFrom};
use std::num::NonZeroU32;
use std::ops::Range;
use std::path::{Path, PathBuf};

const BLOCK: usize = 4096;
const PREVIEW: usize = RATE as usize * 12;
const PREVIEW_FADE: usize = RATE as usize * 80 / 1000;

#[derive(Clone, Copy)]
pub struct StemMix {
    deltas: [f32; 4],
}

impl StemMix {
    pub fn new(gains_db: [i32; 4], muted: u8) -> Result<Self> {
        if muted & !15 != 0 || gains_db.iter().any(|gain| !(-6..=6).contains(gain)) {
            return Err("Invalid stem mix: expected four gains between -6 and +6 dB and a four-bit mute mask".into());
        }
        Ok(Self {
            deltas: std::array::from_fn(|index| {
                if muted & (1 << index) != 0 {
                    -1.0
                } else {
                    10.0_f32.powf(gains_db[index] as f32 / 20.0) - 1.0
                }
            }),
        })
    }

    pub fn is_unity(self) -> bool {
        self.deltas == [0.0; 4]
    }

    fn apply(self, original: Frame, stems: &StemFrame) -> Frame {
        if self.is_unity() {
            return original;
        }
        // residual = original - sum(stems). Apply the deltas to leave it intact.
        std::array::from_fn(|channel| {
            let correction: f32 = self
                .deltas
                .iter()
                .enumerate()
                .map(|(index, delta)| delta * stems[index * 2 + channel])
                .sum();
            original[channel] + correction
        })
    }
}

/// Read a small, seekable window of the existing SCNet cache on the source clock.
pub struct StemReader {
    directory: PathBuf,
    frames: usize,
    last_chunk: usize,
    original: Option<Original>,
    stored: Option<[PcmFile; 4]>,
    chunk: Option<(usize, File, Option<File>)>,
    window: Range<usize>,
    source: Vec<Frame>,
    track: Vec<Frame>,
    original_window: Range<usize>,
    stems: Vec<StemFrame>,
    overlap: Vec<StemFrame>,
}

enum Original {
    Raw(File),
    Audio(PcmFile),
}

impl StemReader {
    pub fn open(directory: &Path) -> Result<Self> {
        Self::open_source(directory, None)
    }

    pub fn open_source(directory: &Path, source: Option<&Path>) -> Result<Self> {
        let mut reader = Self::open_tracks(directory)?;
        let raw = directory.join("source.f32");
        reader.original = Some(if reader.stored.is_none() {
            Original::Raw(File::open(raw)?)
        } else {
            Original::Audio(PcmFile::open(
                source.ok_or("Falta el audio original de los stems")?,
                NonZeroU32::new(RATE).unwrap(),
            )?)
        });
        Ok(reader)
    }

    pub(crate) fn open_tracks(directory: &Path) -> Result<Self> {
        let rate = NonZeroU32::new(RATE).unwrap();
        let (audio, stored) = match Storage::read(directory)
            .ok()
            .filter(|storage| storage.complete(directory))
        {
            Some(storage) => {
                let quality = Quality::parse(&storage.quality)?;
                let track = |channel| {
                    PcmFile::open(&directory.join(Storage::track_name(quality, channel)), rate)
                };
                (
                    storage.audio(),
                    Some([track(0)?, track(1)?, track(2)?, track(3)?]),
                )
            }
            None => (read_audio(directory)?, None),
        };
        Ok(Self {
            directory: directory.into(),
            frames: audio.frames,
            last_chunk: chunks(audio.frames) - 1,
            original: None,
            stored,
            chunk: None,
            window: 0..0,
            original_window: 0..0,
            source: vec![[0.0; 2]; BLOCK],
            track: vec![[0.0; 2]; BLOCK],
            stems: vec![[0.0; 8]; BLOCK],
            overlap: vec![[0.0; 8]; BLOCK],
        })
    }

    pub(crate) fn frame_count(&self) -> usize {
        self.frames
    }

    pub(crate) fn stems_at(&mut self, frame: usize) -> Result<StemFrame> {
        self.window(frame)?;
        Ok(self.stems[frame - self.window.start])
    }

    fn window(&mut self, frame: usize) -> Result<()> {
        if self.window.contains(&frame) {
            return Ok(());
        }
        if let Some(tracks) = &mut self.stored {
            let count = (self.frames - frame).min(BLOCK);
            for (channel, track) in tracks.iter_mut().enumerate() {
                track.read_at(frame, &mut self.track[..count])?;
                for (stems, &[left, right]) in self.stems.iter_mut().zip(&self.track[..count]) {
                    stems[channel * 2] = left * HEADROOM;
                    stems[channel * 2 + 1] = right * HEADROOM;
                }
            }
            self.window = frame..frame + count;
            return Ok(());
        }
        let index = (frame / STEP).min(self.last_chunk);
        let start = index * STEP;
        let count = (self.frames - frame)
            .min(BLOCK)
            .min(if index < self.last_chunk {
                start + STEP - frame
            } else {
                BLOCK
            });
        self.window = 0..0;
        if self
            .chunk
            .as_ref()
            .is_none_or(|(cached, _, _)| *cached != index)
        {
            let current = File::open(chunk_path(&self.directory, index))?;
            let previous = (index > 0)
                .then(|| File::open(chunk_path(&self.directory, index - 1)))
                .transpose()?;
            self.chunk = Some((index, current, previous));
        }
        let (_, current, previous) = self.chunk.as_mut().unwrap();
        let offset = frame - start;
        read_at(current, offset, &mut self.stems[..count])?;
        if let Some(previous) = previous.as_mut().filter(|_| offset < OVERLAP) {
            let length = count.min(OVERLAP - offset);
            read_at(previous, STEP + offset, &mut self.overlap[..length])?;
            merge_overlap(&mut self.stems[..length], &self.overlap[..length], offset);
        }
        self.window = frame..frame + count;
        Ok(())
    }

    fn frame(&mut self, index: usize, mix: StemMix) -> Result<(Frame, Frame)> {
        let index = index.min(self.frames - 1);
        if !self.original_window.contains(&index) {
            let count = (self.frames - index).min(BLOCK);
            let output = &mut self.source[..count];
            match self
                .original
                .as_mut()
                .ok_or("Falta el audio original de los stems")?
            {
                Original::Raw(file) => read_at(file, index, output)?,
                Original::Audio(file) => file.read_at(index, output)?,
            }
            self.original_window = index..index + count;
        }
        let original = self.source[index - self.original_window.start];
        if mix.is_unity() {
            return Ok((original, original));
        }
        let stems = self.stems_at(index)?;
        Ok((original, mix.apply(original, &stems)))
    }

    fn mixed_frame(&mut self, frame: u64, rate: u32, mix: StemMix) -> Result<Option<Frame>> {
        let position = frame * u64::from(RATE);
        let index = (position / u64::from(rate)) as usize;
        if index >= self.frames {
            return Ok(None);
        }
        let fraction = (position % u64::from(rate)) as f32 / rate as f32;
        let (_, mut mixed) = self.frame(index, mix)?;
        if fraction > 0.0 {
            let (_, next) = self.frame(index + 1, mix)?;
            for channel in 0..2 {
                mixed[channel] += fraction * (next[channel] - mixed[channel]);
            }
        }
        Ok(Some(mixed))
    }

    /// Mix at the deck's track-local position. PCM outside the cache keeps
    /// the decoder's samples, as in the live ExoPlayer sink.
    pub fn pcm_float(
        &mut self,
        start: u64,
        rate: NonZeroU32,
        mix: StemMix,
        output: &mut [Frame],
    ) -> Result<()> {
        for (offset, frame) in output.iter_mut().enumerate() {
            let Some(mixed) = self.mixed_frame(start + offset as u64, rate.get(), mix)? else {
                break;
            };
            *frame = mixed;
        }
        Ok(())
    }

    /// Same PCM conversion as the saved WAV, with interpolation for a different
    /// decoder rate. The decoder's PCM already in the buffer covers samples outside
    /// the cache. At unity the caller can forward the decoder buffer verbatim.
    pub fn pcm_encoded(
        &mut self,
        presentation_us: i64,
        rate: u32,
        channels: usize,
        mix: StemMix,
        encoding: i32,
        output: &mut [u8],
    ) -> Result<()> {
        // Width in bytes, with a separate code for float and big endian PCM.
        let width = match encoding {
            1..=4 => encoding as usize,
            -2 => 2,
            -4 => 4,
            _ => return Err("Unsupported PCM encoding for stems".into()),
        };
        if !matches!(channels, 1 | 2) || rate == 0 || output.len() % (channels * width) != 0 {
            return Err("Invalid PCM block for stems".into());
        }
        let start = (presentation_us * i64::from(rate) + 500_000).div_euclid(1_000_000);
        for (offset, output) in output.chunks_exact_mut(channels * width).enumerate() {
            let frame = start + offset as i64;
            if frame < 0 {
                continue;
            }
            let Some(mut mixed) = self.mixed_frame(frame as u64, rate, mix)? else {
                break;
            };
            if channels == 1 {
                mixed[0] = (mixed[0] + mixed[1]) * 0.5;
            }
            for (out, sample) in output.chunks_exact_mut(width).zip(mixed) {
                encode_pcm(out, sample, encoding);
            }
        }
        Ok(())
    }
}

fn read_at<T: bytemuck::Pod>(file: &mut File, offset: usize, output: &mut [T]) -> Result<()> {
    file.seek(SeekFrom::Start((offset * size_of::<T>()) as u64))?;
    read_frames(file, output)?;
    Ok(())
}

fn merge_overlap(stems: &mut [StemFrame], previous: &[StemFrame], offset: usize) {
    for (index, (next, previous)) in stems.iter_mut().zip(previous).enumerate() {
        let weight = (offset + index) as f32 / (OVERLAP - 1) as f32;
        for (sample, old) in next.iter_mut().zip(previous) {
            *sample = old + weight * (*sample - old);
        }
    }
}

pub fn render(
    directory: &Path,
    output: &Path,
    gains_db: [i32; 4],
    control: &Control,
) -> Result<()> {
    render_with_progress(directory, output, gains_db, control, |_, _| {})
}

pub fn render_with_progress(
    directory: &Path,
    output: &Path,
    gains_db: [i32; 4],
    control: &Control,
    progress: impl FnMut(usize, usize),
) -> Result<()> {
    render_comparison(
        directory,
        output,
        StemMix::new(gains_db, 0)?,
        control,
        progress,
    )
}

pub fn render_saved(directory: &Path, output: &Path, mix: StemMix) -> Result<()> {
    render_saved_source(directory, None, output, mix)
}

pub fn render_saved_source(
    directory: &Path,
    source: Option<&Path>,
    output: &Path,
    mix: StemMix,
) -> Result<()> {
    render_mix(directory, source, output, mix, false, || Ok(()), |_, _| {})
}

pub fn render_comparison(
    directory: &Path,
    output: &Path,
    mix: StemMix,
    control: &Control,
    progress: impl FnMut(usize, usize),
) -> Result<()> {
    render_comparison_source(directory, None, output, mix, control, progress)
}

pub fn render_comparison_source(
    directory: &Path,
    source: Option<&Path>,
    output: &Path,
    mix: StemMix,
    control: &Control,
    progress: impl FnMut(usize, usize),
) -> Result<()> {
    fs::create_dir_all(output)?;
    render_mix(
        directory,
        source,
        &output.join("mix.wav"),
        mix,
        true,
        || control.check(),
        progress,
    )
}

fn render_mix(
    directory: &Path,
    source: Option<&Path>,
    output: &Path,
    mix: StemMix,
    comparison: bool,
    check: impl Fn() -> Result<()>,
    mut progress: impl FnMut(usize, usize),
) -> Result<()> {
    let mut reader = StemReader::open_source(directory, source)?;
    let frames = reader.frames;
    let mut wav = wav_writer(output)?;
    let preview_len = if comparison { frames.min(PREVIEW) } else { 0 };
    let preview_start = (frames - preview_len) / 3;
    let preview_fade = PREVIEW_FADE.min(preview_len / 12).max(1);
    let mut clip = comparison
        .then(|| wav_writer(&output.with_file_name("ab.wav")))
        .transpose()?;
    for index in 0..frames {
        if index % BLOCK == 0 {
            check()?;
            progress(index, frames);
        }
        let (original, mixed) = reader.frame(index, mix)?;
        write_pcm(&mut wav, mixed)?;
        if let Some(clip) = clip
            .as_mut()
            .filter(|_| (preview_start..preview_start + preview_len).contains(&index))
        {
            let index = index - preview_start;
            let in_b = index.saturating_sub(preview_len / 3);
            let out_b = (2 * preview_len / 3).saturating_sub(index);
            let wet = in_b.min(out_b).min(preview_fade) as f32 / preview_fade as f32;
            write_pcm(
                clip,
                std::array::from_fn(|channel| {
                    original[channel] + wet * (mixed[channel] - original[channel])
                }),
            )?;
        }
    }
    wav.finalize()?;
    if let Some(clip) = clip {
        clip.finalize()?;
    }
    progress(frames, frames);
    check()
}

fn wav_writer(path: &Path) -> Result<hound::WavWriter<BufWriter<File>>> {
    Ok(hound::WavWriter::create(
        path,
        hound::WavSpec {
            channels: 2,
            sample_rate: RATE,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )?)
}

fn encode_pcm(out: &mut [u8], sample: f32, encoding: i32) {
    match encoding {
        1 => out[0] = (sample * 128.0 + 128.0).round().clamp(0.0, 255.0) as u8,
        2 => out.copy_from_slice(&pcm16(sample).to_le_bytes()),
        -2 => out.copy_from_slice(&pcm16(sample).to_be_bytes()),
        3 => {
            let value = (sample * 8_388_608.0)
                .round()
                .clamp(-8_388_608.0, 8_388_607.0) as i32;
            out.copy_from_slice(&value.to_le_bytes()[..3]);
        }
        4 => out.copy_from_slice(&((sample * 2_147_483_648.0).round() as i32).to_le_bytes()),
        -4 => out.copy_from_slice(&sample.clamp(-1.0, 1.0).to_le_bytes()),
        _ => unreachable!(),
    }
}

fn pcm16(sample: f32) -> i16 {
    (sample * 32768.0).round().clamp(-32768.0, 32767.0) as i16
}

fn write_pcm(wav: &mut hound::WavWriter<BufWriter<File>>, frame: Frame) -> Result<()> {
    for sample in frame {
        wav.write_sample(pcm16(sample))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use automix_core::{MixStrategy, PcmSource, TransitionPlan};
    use automix_decode::DecodeError;
    use automix_playback::{DeckEffect, DualDeck};
    use std::io::Write;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    const DECK_RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();

    struct ConstantPcm(Frame, usize);

    impl PcmSource for ConstantPcm {
        type Error = DecodeError;

        fn sample_rate(&self) -> NonZeroU32 {
            DECK_RATE
        }

        fn read_frames(&mut self, output: &mut [Frame]) -> std::result::Result<usize, DecodeError> {
            let count = output.len().min(self.1);
            output[..count].fill(self.0);
            self.1 -= count;
            Ok(count)
        }
    }

    struct TestStemEffect(Option<(StemReader, StemMix)>);

    impl DeckEffect for TestStemEffect {
        fn apply(&mut self, position: u64, frames: &mut [Frame]) {
            if let Some((reader, mix)) = &mut self.0 {
                reader.pcm_float(position, DECK_RATE, *mix, frames).unwrap();
            }
        }
    }

    impl Drop for TestStemEffect {
        fn drop(&mut self) {
            if let Some((reader, _)) = self.0.take() {
                let directory = reader.directory.clone();
                drop(reader);
                let _ = fs::remove_dir_all(directory);
            }
        }
    }

    fn cache_effect(original: Frame, voice: Frame, mix: StemMix) -> Result<TestStemEffect> {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let path = std::env::temp_dir().join(format!("automix-stems-transition-{unique}"));
        fs::create_dir(&path)?;
        let result = (|| {
            let frames = RATE as usize * 2;
            fs::write(
                path.join("audio.json"),
                format!(r#"{{"frames":{frames},"mean":0.0,"deviation":1.0}}"#),
            )?;
            fs::write(
                path.join("source.f32"),
                bytemuck::cast_slice(&vec![original; frames]),
            )?;
            let stems = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, voice[0], voice[1]];
            fs::write(
                chunk_path(&path, 0),
                bytemuck::cast_slice(&vec![stems; frames]),
            )?;
            // The reader opens chunks as needed, so the test owns the folder until its deck is dropped.
            Ok(TestStemEffect(Some((StemReader::open(&path)?, mix))))
        })();
        if result.is_err() {
            fs::remove_dir_all(path)?;
        }
        result
    }

    #[test]
    fn dj_uses_live_outgoing_and_saved_incoming_stems_through_handoff() -> Result<()> {
        let adjusted = StemMix::new([0, 0, 0, -6], 0)?;
        let muted = StemMix::new([0, 0, 0, -6], 8)?;
        let outgoing = cache_effect([0.5, 0.0], [0.25, 0.0], adjusted)?;
        let incoming = cache_effect([0.15, 0.25], [0.0, 0.25], muted)?;
        let mut decks = DualDeck::with_effect(
            ConstantPcm([0.5, 0.0], 96_000),
            DECK_RATE,
            Duration::from_secs(1),
            Default::default(),
            outgoing,
        )?;
        let plan = TransitionPlan {
            strategy: MixStrategy::Beatmatched,
            outgoing: 24_000..72_000,
            incoming: 12_000..58_000,
            stretch_ratio: 46.0 / 48.0,
            confidence: 0.9,
            bass_swap: false,
            attenuate_mids: false,
            fallback_reason: None,
        };
        decks.preload_planned_with_effect(
            ConstantPcm([0.15, 0.25], 84_000),
            Default::default(),
            plan.clone(),
            incoming,
        )?;
        let mut before = vec![[0.0; 2]; 24_000];
        assert_eq!(decks.render(&mut before), before.len());
        assert!(before[0][0] > 0.37 && before[0][0] < 0.38);
        // An edit at the start of the overlap also applies to A's already decoded PCM.
        decks.effects_mut().next().unwrap().0.as_mut().unwrap().1 = muted;
        let mut overlap = vec![[0.0; 2]; 48_000];
        assert_eq!(decks.render(&mut overlap), overlap.len());
        assert_eq!(overlap[0], [0.25, 0.0]);
        assert!(
            overlap
                .iter()
                .all(|frame| frame[0].is_finite() && frame[1].abs() < 1e-6)
        );
        assert!(overlap.chunks_exact(480).all(|block| {
            block.iter().map(|frame| frame[0].powi(2)).sum::<f32>() / 480.0 > 0.001
        }));
        let completed = decks.take_transition().unwrap();
        assert_eq!(completed.plan, plan);
        assert_eq!(completed.output_handoff_frame, 72_000);
        let mut next = [[0.0; 2]; 1];
        assert_eq!(decks.render(&mut next), 1);
        assert_eq!(next[0], [0.15, 0.0]);
        assert!((overlap.last().unwrap()[0] - next[0][0]).abs() < 1e-6);
        decks.effects_mut().next().unwrap().0.as_mut().unwrap().1 = adjusted;
        assert_eq!(decks.render(&mut next), 1);
        assert!((next[0][1] - 0.25 * 10.0_f32.powf(-6.0 / 20.0)).abs() < 1e-6);
        Ok(())
    }

    #[test]
    fn short_incoming_retains_stem_pcm_after_smart_handoff() -> Result<()> {
        let mute_voice = StemMix::new([0; 4], 8)?;
        let outgoing = cache_effect([0.5, 0.0], [0.25, 0.0], mute_voice)?;
        let incoming = cache_effect([0.0, 0.5], [0.0, 0.25], mute_voice)?;
        let mut decks = DualDeck::with_effect(
            ConstantPcm([0.5, 0.0], 48_000),
            DECK_RATE,
            Duration::from_secs(1),
            Default::default(),
            outgoing,
        )?;
        decks.reserve_incoming_tail(9_001);
        decks.preload_next_with_effect(
            || Ok(ConstantPcm([0.0, 0.5], 24_001)),
            Default::default(),
            incoming,
        )?;
        let mut audio = vec![[0.0; 2]; 57_002];
        assert_eq!(decks.render(&mut audio), 57_001);
        let completed = decks.take_transition().unwrap();
        assert_eq!(completed.plan.strategy, MixStrategy::SmartCrossfade);
        assert_eq!(completed.plan.incoming.end, 15_000);
        assert_eq!(completed.output_handoff_frame, 48_000);
        assert!(
            audio[47_999..57_001]
                .iter()
                .all(|frame| *frame == [0.0, 0.25])
        );
        assert!(
            audio[..57_001]
                .iter()
                .all(|frame| frame[0].hypot(frame[1]) > 0.24)
        );
        Ok(())
    }

    #[test]
    fn smart_crossfade_keeps_playing_when_incoming_has_no_stems() -> Result<()> {
        let outgoing = cache_effect([0.5, 0.0], [0.25, 0.0], StemMix::new([0; 4], 8)?)?;
        let mut decks = DualDeck::with_effect(
            ConstantPcm([0.5, 0.0], 48_000),
            DECK_RATE,
            Duration::from_millis(250),
            Default::default(),
            outgoing,
        )?;
        decks.preload_next_with_effect(
            || Ok(ConstantPcm([0.0, 0.25], 24_000)),
            Default::default(),
            TestStemEffect(None),
        )?;
        let mut audio = vec![[0.0; 2]; 60_000];
        assert_eq!(decks.render(&mut audio), audio.len());
        let completed = decks.take_transition().unwrap();
        assert_eq!(completed.plan.strategy, MixStrategy::SmartCrossfade);
        assert_eq!(audio[completed.output_start_frame as usize], [0.25, 0.0]);
        assert!(audio[42_000][0] > 0.15 && audio[42_000][1] > 0.15);
        assert_eq!(audio[completed.output_handoff_frame as usize], [0.0, 0.25]);
        assert_eq!(audio.last(), Some(&[0.0, 0.25]));
        assert!(decks.effects_mut().next().unwrap().0.is_none());
        Ok(())
    }

    #[test]
    fn unity_residual_limits_and_mute() {
        let original = [0.5, -0.25];
        let stems = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.25, -0.25];
        assert_eq!(
            StemMix::new([0; 4], 0).unwrap().apply(original, &stems),
            original
        );
        let unity = StemMix::new([0; 4], 0).unwrap();
        assert!(unity.is_unity());
        assert_eq!(
            unity.apply([-0.0, 0.0], &stems)[0].to_bits(),
            (-0.0_f32).to_bits()
        );
        assert!(StemMix::new([0, 0, 0, -7], 0).is_err());
        assert!(StemMix::new([0, 0, 0, 7], 0).is_err());
        assert!(StemMix::new([0; 4], 16).is_err());
        for gain in [-6, 6] {
            let gains = [0, 0, 0, gain];
            let mix = StemMix::new(gains, 0).unwrap();
            let expected = 0.25 * 10.0_f32.powf(gain as f32 / 20.0);
            assert_eq!(mix.apply(original, &stems), [0.25 + expected, -expected]);
            assert_eq!(
                StemMix::new(gains, 8).unwrap().apply(original, &stems),
                [0.25, 0.0]
            );
            assert_eq!(
                StemMix::new(gains, 0).unwrap().apply(original, &stems),
                mix.apply(original, &stems)
            );
        }
    }

    #[test]
    fn overlap_crosses_without_a_level_step() {
        let mut next = [[1.0; 8]; 3];
        merge_overlap(&mut next, &[[0.0; 8]; 3], OVERLAP - 3);
        assert_eq!(next[0], [1.0 - 2.0 / (OVERLAP - 1) as f32; 8]);
        assert_eq!(next[2], [1.0; 8]);
    }

    #[test]
    fn reads_existing_cache_live_and_saves_identical_pcm() -> Result<()> {
        let unique = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let directory = std::env::temp_dir().join(format!("automix-stems-{unique}"));
        fs::create_dir(&directory)?;
        let result = (|| {
            fs::write(
                directory.join("audio.json"),
                r#"{"frames":4,"mean":0.0,"deviation":1.0}"#,
            )?;
            File::create(directory.join("source.f32"))?
                .write_all(bytemuck::cast_slice(&[[0.5_f32, -0.25]; 4]))?;
            File::create(chunk_path(&directory, 0))?.write_all(bytemuck::cast_slice(
                &[[0.0_f32, 0.0, 0.0, 0.0, 0.0, 0.0, 0.25, -0.25]; 4],
            ))?;
            let mut reader = StemReader::open(&directory)?;
            let mut live = [0; 16];
            let gains = [0, 0, 0, -6];
            let adjusted = StemMix::new(gains, 0)?;
            reader.pcm_encoded(0, RATE, 2, adjusted, 2, &mut live)?;
            let adjusted_pcm = live;
            let muted = StemMix::new(gains, 8)?;
            reader.pcm_encoded(0, RATE, 2, muted, 2, &mut live)?;
            assert_ne!(live, adjusted_pcm);
            assert!(live.chunks_exact(4).all(|frame| frame == [0, 32, 0, 0]));
            assert!(!directory.join("mix.wav").exists());
            render_saved(&directory, &directory.join("mix.wav"), muted)?;
            let wav = hound::WavReader::open(directory.join("mix.wav"))?;
            let saved = wav
                .into_samples::<i16>()
                .flat_map(|sample| sample.unwrap().to_le_bytes())
                .collect::<Vec<_>>();
            assert_eq!(live.as_slice(), saved);
            let mut partly_available = [17; 24];
            reader.pcm_encoded(-23, RATE, 2, muted, 2, &mut partly_available)?;
            assert_eq!(&partly_available[..4], &[17; 4]);
            assert_eq!(&partly_available[4..20], saved);
            assert_eq!(&partly_available[20..], &[17; 4]);
            reader.pcm_encoded(0, RATE, 2, adjusted, 2, &mut live)?;
            assert_eq!(live, adjusted_pcm);
            Ok(())
        })();
        fs::remove_dir_all(directory)?;
        result
    }
}
