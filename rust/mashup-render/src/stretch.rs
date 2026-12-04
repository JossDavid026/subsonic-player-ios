use crate::clip::ClipInput;
use crate::{BLOCK, RATE, Result};
use automix_core::Frame;
use signalsmith_stretch::Stretch;

pub(crate) struct Stretched {
    processor: Stretch,
    source_frames: usize,
    destination_frames: usize,
    source_remaining: usize,
    generated: usize,
    skip: usize,
    input: Vec<Frame>,
    rendered: Vec<Frame>,
    tail_cursor: Option<usize>,
}

impl Stretched {
    pub(crate) fn new(
        input: &mut ClipInput,
        source_frames: usize,
        destination_frames: usize,
        pitch: f32,
        preserve_formants: bool,
    ) -> Result<Self> {
        let window = RATE.get() as usize * 12 / 100;
        let short = source_frames.min(destination_frames) / 2;
        let mut processor = if short < window {
            let window = short.max(256);
            Stretch::new(2, window, window / 4)
        } else {
            Stretch::preset_default(2, RATE.get())
        };
        processor.set_transpose_factor_semitones(pitch, None);
        if preserve_formants && pitch != 0.0 {
            processor.set_formant_factor(1.0, true);
        }
        let mut preroll = vec![[0.0; 2]; processor.input_latency()];
        let real = source_frames.min(preroll.len());
        input.read(&mut preroll[..real])?;
        processor.seek(
            preroll.as_flattened(),
            source_frames as f64 / destination_frames as f64,
        );
        let skip = processor.output_latency();
        Ok(Self {
            processor,
            source_frames,
            destination_frames,
            source_remaining: source_frames - real,
            generated: 0,
            skip,
            input: preroll,
            rendered: Vec::with_capacity(BLOCK.max(skip)),
            tail_cursor: None,
        })
    }

    pub(crate) fn read(&mut self, input: &mut ClipInput, mut output: &mut [Frame]) -> Result<()> {
        while !output.is_empty() {
            if self.generated == self.destination_frames {
                return self.read_tail(output);
            }
            let count = (output.len() + self.skip)
                .min(BLOCK)
                .min(self.destination_frames - self.generated);
            let after = self.generated + count;
            let input_count = self.input_position(after) - self.input_position(self.generated);
            let real = input_count.min(self.source_remaining);

            self.input.resize(input_count, [0.0; 2]);
            input.read(&mut self.input[..real])?;
            self.input[real..].fill([0.0; 2]);
            self.source_remaining -= real;
            self.rendered.resize(count, [0.0; 2]);
            self.processor
                .process(self.input.as_flattened(), self.rendered.as_flattened_mut());
            self.generated = after;

            let drop = count.min(self.skip);
            self.skip -= drop;
            let (ready, remainder) = output.split_at_mut(count - drop);
            ready.copy_from_slice(&self.rendered[drop..]);
            output = remainder;
        }
        Ok(())
    }

    fn input_position(&self, rendered: usize) -> usize {
        // Use the cumulative ratio so integer block rounding cannot move the clip's end.
        (rendered as u64 * self.source_frames as u64 / self.destination_frames as u64) as usize
    }

    fn read_tail(&mut self, output: &mut [Frame]) -> Result<()> {
        let start = match self.tail_cursor {
            Some(offset) => offset,
            None => {
                self.rendered
                    .resize(self.processor.output_latency(), [0.0; 2]);
                self.processor.flush(self.rendered.as_flattened_mut());
                self.skip
            }
        };
        let end = start + output.len();
        let tail = self
            .rendered
            .get(start..end)
            .ok_or("La transformación terminó antes del clip")?;
        output.copy_from_slice(tail);
        self.tail_cursor = Some(end);
        Ok(())
    }
}
