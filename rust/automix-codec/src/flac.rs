use super::{Result, read_block};
use automix_core::PcmSource;
use automix_decode::DecodeError;
use flacenc::{
    bitsink::ByteSink,
    component::{BitRepr, Stream},
    config,
    error::Verify,
    source::{Fill, FrameBuf},
};
use std::{
    fs::File,
    io::{BufWriter, Seek, Write},
    path::Path,
};

const BLOCK: usize = 4096;
const BITS: usize = 24;

pub fn write(
    source: &mut dyn PcmSource<Error = DecodeError>,
    output: &Path,
    channels: usize,
    scale: f32,
    check: impl Fn() -> Result<()>,
) -> Result<()> {
    let options = config::Encoder::default()
        .into_verified()
        .map_err(|(_, error)| error)?;
    let mut stream = Stream::new(source.sample_rate().get() as usize, channels, BITS)?;
    let mut sink = ByteSink::new();
    stream.write(&mut sink)?;
    let mut writer = BufWriter::new(File::create(output)?);
    writer.write_all(sink.as_slice())?;
    let mut pcm = [[0.0; 2]; BLOCK];
    let mut interleaved = Vec::with_capacity(BLOCK * channels);
    let mut samples = FrameBuf::with_size(channels, BLOCK)?;
    let mut number = 0;
    loop {
        check()?;
        let count = read_block(source, None, &mut pcm)?;
        if count == 0 {
            break;
        }
        interleaved.clear();
        interleaved.extend(
            pcm[..count]
                .iter()
                .flat_map(|frame| frame[..channels].iter())
                .map(|sample| {
                    (sample * scale * 8_388_608.0)
                        .round()
                        .clamp(-8_388_608.0, 8_388_607.0) as i32
                }),
        );
        samples
            .fill_interleaved(&interleaved)
            .map_err(|error| error.to_string())?;
        let frame =
            flacenc::encode_fixed_size_frame(&options, &samples, number, stream.stream_info())
                .map_err(|error| error.to_string())?;
        stream.stream_info_mut().update_frame_info(&frame);
        sink.clear();
        frame.write(&mut sink)?;
        writer.write_all(sink.as_slice())?;
        number += 1;
    }
    if number == 0 {
        return Err("El archivo no contiene audio".into());
    }
    // Fixed-block streams use the same block size in STREAMINFO even when the
    // final frame is shorter. The update above also records the total samples.
    stream.stream_info_mut().set_block_sizes(BLOCK, BLOCK)?;
    sink.clear();
    stream.write(&mut sink)?;
    writer.rewind()?;
    writer.write_all(sink.as_slice())?;
    writer.flush()?;
    writer.get_ref().sync_all()?;
    Ok(())
}
