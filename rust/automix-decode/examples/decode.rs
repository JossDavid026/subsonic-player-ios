use automix_core::PcmSource;
use automix_decode::Decoder;
use std::error::Error;

fn main() -> Result<(), Box<dyn Error>> {
    let path = std::env::args_os()
        .nth(1)
        .ok_or("usage: decode <local audio>")?;
    let mut decoder = Decoder::open(path)?;
    let mut output = [[0.0; 2]; 257];
    let mut blocks = 0_u64;
    let mut frames = 0_u64;
    let mut largest_block = 0;
    loop {
        let count = decoder.read_frames(&mut output)?;
        if count == 0 {
            break;
        }
        blocks += 1;
        frames += count as u64;
        largest_block = largest_block.max(count);
    }
    println!(
        "sample_rate={} input_channels={} frames={frames} blocks={blocks} largest_block={largest_block}",
        decoder.sample_rate(),
        decoder.input_channels()
    );
    Ok(())
}
