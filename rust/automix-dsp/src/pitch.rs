use automix_core::Frame;
use signalsmith_stretch::Stretch;

/// The same transposition engine as Mashup, with a 1:1 frame ratio for playback.
pub struct PitchShift {
    stretch: Stretch,
}

impl PitchShift {
    pub fn new(rate: u32, semitones: i32) -> Option<Self> {
        if !(8_000..=192_000).contains(&rate) || !(-6..=6).contains(&semitones) {
            return None;
        }
        let mut shift = Self {
            stretch: Stretch::preset_default(2, rate),
        };
        shift.set_semitones(semitones);
        Some(shift)
    }

    pub fn set_semitones(&mut self, semitones: i32) {
        self.stretch
            .set_transpose_factor_semitones(semitones.clamp(-6, 6) as f32, None);
        self.stretch.set_formant_factor(1.0, semitones != 0);
    }

    pub fn latency(&self) -> usize {
        self.stretch.input_latency() + self.stretch.output_latency()
    }

    pub fn process(&mut self, input: &[Frame], output: &mut [Frame]) {
        assert_eq!(input.len(), output.len());
        self.stretch
            .process(input.as_flattened(), output.as_flattened_mut());
    }
}
