use super::{Result, read_block};
use automix_core::PcmSource;
use automix_decode::DecodeError;
use automix_playback::RateConverter;
use ogg::{PacketWriteEndInfo as Page, PacketWriter};
use opusic_sys::*;
use std::{
    fs::File,
    io::{BufWriter, Write},
    num::NonZeroU32,
    path::Path,
    ptr::NonNull,
};

const RATE: NonZeroU32 = NonZeroU32::new(48_000).unwrap();
const BLOCK: usize = 960; // 20 ms
const SERIAL: u32 = 1;

struct Encoder(NonNull<OpusEncoder>);
impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe { opus_encoder_destroy(self.0.as_ptr()) }
    }
}

fn check_opus(status: i32) -> Result<i32> {
    if status < 0 {
        return Err(format!("Error de libopus ({status})").into());
    }
    Ok(status)
}

pub fn write(
    source: &mut dyn PcmSource<Error = DecodeError>,
    output: &Path,
    channels: usize,
    scale: f32,
    bitrate: i32,
    check: impl Fn() -> Result<()>,
) -> Result<()> {
    let mut status = 0;
    let encoder = unsafe {
        opus_encoder_create(
            RATE.get() as i32,
            channels as i32,
            OPUS_APPLICATION_AUDIO,
            &mut status,
        )
    };
    check_opus(status)?;
    let encoder = Encoder(NonNull::new(encoder).ok_or("No se pudo crear el codificador Opus")?);
    let mut delay = 0;
    unsafe {
        check_opus(opus_encoder_ctl(
            encoder.0.as_ptr(),
            OPUS_SET_BITRATE_REQUEST,
            bitrate,
        ))?;
        check_opus(opus_encoder_ctl(
            encoder.0.as_ptr(),
            OPUS_SET_VBR_REQUEST,
            0_i32,
        ))?;
        check_opus(opus_encoder_ctl(
            encoder.0.as_ptr(),
            OPUS_GET_LOOKAHEAD_REQUEST,
            &mut delay as *mut i32,
        ))?;
    }

    let mut ogg = PacketWriter::new(BufWriter::new(File::create(output)?));
    let mut head = b"OpusHead\x01".to_vec();
    head.push(channels as u8);
    head.extend_from_slice(&(delay as u16).to_le_bytes());
    head.extend_from_slice(&RATE.get().to_le_bytes());
    head.extend_from_slice(&[0, 0, 0]); // Output gain and mapping family 0.
    ogg.write_packet(head, SERIAL, Page::EndPage, 0)?;
    let mut tags = b"OpusTags".to_vec();
    let vendor = b"Subsonic Player";
    tags.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
    tags.extend_from_slice(vendor);
    tags.extend_from_slice(&1_u32.to_le_bytes());
    let comment = format!("SUBSONIC_QUALITY=opus{}", bitrate / 1000);
    tags.extend_from_slice(&(comment.len() as u32).to_le_bytes());
    tags.extend_from_slice(comment.as_bytes());
    ogg.write_packet(tags, SERIAL, Page::EndPage, 0)?;

    let mut converter = (source.sample_rate() != RATE)
        .then(|| RateConverter::new(source.sample_rate(), RATE))
        .transpose()?;
    let mut pcm = [[0.0; 2]; BLOCK];
    let mut input = [0.0; BLOCK * 2];
    let mut packet = [0_u8; 1276];
    let mut frames = 0_u64;
    let mut granule = 0_u64;
    let mut ended = false;
    loop {
        check()?;
        let count = if ended {
            0
        } else {
            read_block(source, converter.as_mut(), &mut pcm)?
        };
        ended = count < BLOCK;
        frames += count as u64;
        if frames == 0 {
            return Err("El archivo no contiene audio".into());
        }
        pcm[count..].fill([0.0; 2]);
        for (sample, out) in pcm
            .iter()
            .flat_map(|frame| frame[..channels].iter())
            .zip(&mut input)
        {
            *out = (sample * scale).clamp(-1.0, 1.0);
        }
        let bytes = unsafe {
            opus_encode_float(
                encoder.0.as_ptr(),
                input.as_ptr(),
                BLOCK as i32,
                packet.as_mut_ptr(),
                packet.len() as i32,
            )
        };
        let bytes = check_opus(bytes)? as usize;
        granule += BLOCK as u64;
        if ended && frames + delay as u64 <= granule {
            ogg.write_packet(
                &packet[..bytes],
                SERIAL,
                Page::EndStream,
                frames + delay as u64,
            )?;
            break;
        }
        // A modest page interval gives offline seeking a fine-grained index.
        let page = if granule % 24_000 == 0 {
            Page::EndPage
        } else {
            Page::NormalPacket
        };
        ogg.write_packet(packet[..bytes].to_vec(), SERIAL, page, granule)?;
    }
    let mut writer = ogg.into_inner();
    writer.flush()?;
    writer.get_ref().sync_all()?;
    Ok(())
}
