use crate::PlaybackError;
use audioadapter_buffers::direct::InterleavedSlice;
use automix_core::{Frame, PcmSource};
use automix_decode::DecodeError;
use rubato::{Fft, FixedSync, Indexing, Resampler};
use std::num::NonZeroU32;
use std::ops::Range;

/// Streaming stereo rate conversion with latency compensation.
pub struct RateConverter {
    fft: Fft<f32>,
    input: Vec<Frame>,
    output: Vec<Frame>,
    ready: Range<usize>,
    delay: usize,
    input_rate: u64,
    output_rate: u64,
    input_frames: u64,
    output_frames: u64,
    ended: bool,
    decode_error: Option<DecodeError>,
}

impl RateConverter {
    pub fn new(input: NonZeroU32, output: NonZeroU32) -> Result<Self, PlaybackError> {
        let input = input.get();
        let output = output.get();
        for rate in [input, output] {
            if !(4_000..=384_000).contains(&rate) {
                return Err(PlaybackError::UnsupportedRate(rate));
            }
        }
        let fft = Fft::<f32>::new(input as usize, output as usize, 1024, 2, FixedSync::Both)
            .map_err(|error| PlaybackError::Resample(Box::new(error)))?;
        Ok(Self {
            input: vec![[0.0; 2]; fft.input_frames_next()],
            output: vec![[0.0; 2]; fft.output_frames_max()],
            ready: 0..0,
            delay: fft.output_delay(),
            fft,
            input_rate: u64::from(input),
            output_rate: u64::from(output),
            input_frames: 0,
            output_frames: 0,
            ended: false,
            decode_error: None,
        })
    }

    pub fn read_frames(
        &mut self,
        source: &mut dyn PcmSource<Error = DecodeError>,
        output: &mut [Frame],
    ) -> Result<usize, PlaybackError> {
        while self.ready.is_empty() {
            let valid_input = self.fill_input(source);
            let expected_frames = self.input_frames * self.output_rate / self.input_rate;
            if self.ended && self.output_frames >= expected_frames {
                return self
                    .decode_error
                    .take()
                    .map_or(Ok(0), |error| Err(error.into()));
            }
            let indexing = Indexing::new().partial_len(valid_input);
            let input = InterleavedSlice::new(self.input.as_flattened(), 2, self.input.len())
                .expect("stereo input buffer");
            let output_len = self.output.len();
            let mut converted =
                InterleavedSlice::new_mut(self.output.as_flattened_mut(), 2, output_len)
                    .expect("stereo output buffer");
            let (_, generated) = self
                .fft
                .process_into_buffer(&input, &mut converted, Some(&indexing))
                .map_err(|error| PlaybackError::Resample(Box::new(error)))?;

            // Drop filter latency at the beginning and keep only the
            // rate-adjusted source duration when flushing the final chunk.
            let skip = self.delay.min(generated);
            self.delay -= skip;
            let available = generated - skip;
            let valid = if self.ended {
                u64::min(available as u64, expected_frames - self.output_frames) as usize
            } else {
                available
            };
            self.ready = skip..skip + valid;
            self.output_frames += valid as u64;
        }
        let count = output.len().min(self.ready.len());
        output[..count].copy_from_slice(&self.output[self.ready.start..self.ready.start + count]);
        self.ready.start += count;
        Ok(count)
    }

    fn fill_input(&mut self, source: &mut dyn PcmSource<Error = DecodeError>) -> usize {
        let mut filled = 0;
        while !self.ended && filled < self.input.len() {
            match source.read_frames(&mut self.input[filled..]) {
                Ok(0) => self.ended = true,
                Ok(count) => filled += count,
                Err(error) => {
                    self.ended = true;
                    self.decode_error = Some(error);
                }
            }
        }
        self.input_frames += filled as u64;
        filled
    }
}
