use automix_core::PcmSource;
use automix_decode::Decoder;
use std::io::Cursor;

fn wav(channels: u16, frames: usize) -> Cursor<Vec<u8>> {
    let rate = 48_000_u32;
    let block_align = channels * 2;
    let data_bytes = frames as u32 * u32::from(block_align);
    let mut bytes = Vec::new();

    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16_u32.to_le_bytes());
    bytes.extend_from_slice(&1_u16.to_le_bytes());
    bytes.extend_from_slice(&channels.to_le_bytes());
    bytes.extend_from_slice(&rate.to_le_bytes());
    bytes.extend_from_slice(&(rate * u32::from(block_align)).to_le_bytes());
    bytes.extend_from_slice(&block_align.to_le_bytes());
    bytes.extend_from_slice(&16_u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_bytes.to_le_bytes());

    for index in 0..frames {
        let sample = (index % 2_048) as i16;
        bytes.extend_from_slice(&sample.to_le_bytes());
        if channels == 2 {
            bytes.extend_from_slice(&(-sample).to_le_bytes());
        }
    }
    Cursor::new(bytes)
}

#[test]
fn streams_partial_blocks_in_order_for_mono_and_stereo() {
    let total_frames = 13_109;
    for channels in [1, 2] {
        let mut decoder = Decoder::from_source(wav(channels, total_frames), Some("wav")).unwrap();
        assert_eq!(decoder.sample_rate().get(), 48_000);
        assert_eq!(decoder.input_channels(), usize::from(channels));
        assert_eq!(decoder.read_frames(&mut []).unwrap(), 0);

        let mut decoded_frames = 0;
        let mut short_reads = 0;
        let mut block = [[f32::NAN; 2]; 137];
        loop {
            let count = decoder.read_frames(&mut block).unwrap();
            if count == 0 {
                break;
            }
            assert!(count <= block.len());
            short_reads += usize::from(count < block.len());
            for [left, right] in &block[..count] {
                let expected = (decoded_frames % 2_048) as f32 / 32_768.0;
                assert_eq!(*left, expected);
                assert_eq!(*right, if channels == 2 { -expected } else { expected });
                decoded_frames += 1;
            }
        }
        assert_eq!(decoded_frames, total_frames);
        assert!(short_reads > 1);
        assert_eq!(decoder.read_frames(&mut block).unwrap(), 0);
    }
}

#[test]
fn invalid_file_returns_an_error() {
    assert!(Decoder::from_source(Cursor::new(b"invalid audio"), Some("mp3")).is_err());
}
