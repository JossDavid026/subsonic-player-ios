use automix_core::{Frame, PcmSource};
use automix_decode::Decoder;
use automix_dsp::DeckGain;
use automix_playback::DualDeck;
use std::error::Error;
use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::num::NonZeroU32;
use std::path::Path;
use std::time::Duration;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [from, to, output, seconds] = args.as_slice() else {
        return Err("usage: dual_deck <local A> <local B> <new output.wav> <fade seconds>".into());
    };
    let seconds = seconds
        .to_str()
        .ok_or("invalid fade seconds")?
        .parse::<f64>()?;
    if !(0.0..=30.0).contains(&seconds) {
        return Err("POC fade duration must be between 0 and 30 seconds".into());
    }
    let crossfade = Duration::from_secs_f64(seconds);
    let rate = NonZeroU32::new(48_000).unwrap();
    let gain = DeckGain::default();
    let from = Decoder::open(from)?;
    println!(
        "outgoing_rate={} Hz output_rate={rate} Hz",
        from.sample_rate()
    );
    let mut decks = DualDeck::new(from, rate, crossfade, gain)?;
    match decks.preload_next(|| Decoder::open(to), gain) {
        Ok(frames) => println!("incoming_preloaded_frames={frames}"),
        Err(error) => eprintln!("incoming preload failed, playing A to completion: {error}"),
    }

    let mut wav = Wav::create(Path::new(output), rate.get())?;
    let mut block = [[0.0; 2]; 1024];
    loop {
        let count = decks.render(&mut block);
        if let Some(error) = decks.take_current_error() {
            eprintln!("deck input ended early: {error}");
        }
        if let Some(transition) = decks.take_transition() {
            println!(
                "strategy={:?} fade_start={} overlap={} outgoing={:?} incoming={:?}",
                transition.plan.strategy,
                transition.output_start_frame,
                transition.plan.incoming.end - transition.plan.incoming.start,
                transition.plan.outgoing,
                transition.plan.incoming,
            );
        }
        if count == 0 {
            break;
        }
        wav.write(&block[..count])?;
    }
    println!("rendered_frames={}", wav.finish()?);
    Ok(())
}

struct Wav {
    file: BufWriter<File>,
    data_size: u32,
}

impl Wav {
    fn create(path: &Path, rate: u32) -> std::io::Result<Self> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut file = BufWriter::new(file);
        file.write_all(b"RIFF\0\0\0\0WAVEfmt ")?;
        file.write_all(&16_u32.to_le_bytes())?;
        file.write_all(&1_u16.to_le_bytes())?; // PCM16, stereo.
        file.write_all(&2_u16.to_le_bytes())?;
        file.write_all(&rate.to_le_bytes())?;
        file.write_all(&(rate * 4).to_le_bytes())?;
        file.write_all(&4_u16.to_le_bytes())?;
        file.write_all(&16_u16.to_le_bytes())?;
        file.write_all(b"data\0\0\0\0")?;
        Ok(Self { file, data_size: 0 })
    }

    fn write(&mut self, frames: &[Frame]) -> std::io::Result<()> {
        self.data_size = self
            .data_size
            .checked_add(frames.len() as u32 * 4)
            .filter(|size| *size <= u32::MAX - 36)
            .ok_or_else(|| std::io::Error::other("WAV exceeds RIFF size limit"))?;
        for sample in frames.as_flattened() {
            let pcm = (sample * f32::from(i16::MAX)).round() as i16;
            self.file.write_all(&pcm.to_le_bytes())?;
        }
        Ok(())
    }

    fn finish(mut self) -> std::io::Result<u32> {
        self.file.seek(SeekFrom::Start(4))?;
        self.file.write_all(&(self.data_size + 36).to_le_bytes())?;
        self.file.seek(SeekFrom::Start(40))?;
        self.file.write_all(&self.data_size.to_le_bytes())?;
        self.file.flush()?;
        Ok(self.data_size / 4)
    }
}
