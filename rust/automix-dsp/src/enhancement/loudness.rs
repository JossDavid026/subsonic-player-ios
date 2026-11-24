use automix_core::Frame;
use std::f64::consts::PI;

const BINS: usize = 1001;
const MIN: f64 = -70.0;

struct Filter {
    coefficients: [f64; 5],
    delay: [[f64; 2]; 2],
}

impl Filter {
    fn process(&mut self, frame: [f64; 2]) -> [f64; 2] {
        let [b0, b1, b2, a1, a2] = self.coefficients;
        std::array::from_fn(|channel| {
            let [s1, s2] = self.delay[channel];
            let input = frame[channel];
            let output = b0 * input + s1;
            self.delay[channel] = [b1 * input - a1 * output + s2, b2 * input - a2 * output];
            output
        })
    }

    fn new(coefficients: [f64; 5]) -> Self {
        Self {
            coefficients,
            delay: [[0.0; 2]; 2],
        }
    }
}

pub(super) struct Meter {
    shelf: Filter,
    high_pass: Filter,
    step: usize,
    frames: usize,
    energy: f64,
    steps: [f64; 4],
    blocks: usize,
    histogram: Box<[(u32, f64)]>,
    absolute: (u64, f64),
    pub(super) lufs: Option<f32>,
}

impl Meter {
    pub(super) fn new(rate: u32) -> Self {
        let k = (PI * 1681.974450955533 / f64::from(rate)).tan();
        let q = 0.7071752369554196;
        let high = 10.0_f64.powf(3.999843853973347 / 20.0);
        let middle = high.powf(0.4996667741545416);
        let den = 1.0 + k / q + k * k;
        let shelf = Filter::new([
            (high + middle * k / q + k * k) / den,
            2.0 * (k * k - high) / den,
            (high - middle * k / q + k * k) / den,
            2.0 * (k * k - 1.0) / den,
            (1.0 - k / q + k * k) / den,
        ]);
        let k = (PI * 38.13547087602444 / f64::from(rate)).tan();
        let q = 0.5003270373238773;
        let den = 1.0 + k / q + k * k;
        let high_pass = Filter::new([
            1.0,
            -2.0,
            1.0,
            2.0 * (k * k - 1.0) / den,
            (1.0 - k / q + k * k) / den,
        ]);
        Self {
            shelf,
            high_pass,
            step: (rate / 10) as usize,
            frames: 0,
            energy: 0.0,
            steps: [0.0; 4],
            blocks: 0,
            histogram: vec![(0, 0.0); BINS].into_boxed_slice(),
            absolute: (0, 0.0),
            lufs: None,
        }
    }

    pub(super) fn reset(&mut self) {
        self.shelf.delay = [[0.0; 2]; 2];
        self.high_pass.delay = [[0.0; 2]; 2];
        self.frames = 0;
        self.energy = 0.0;
        self.steps = [0.0; 4];
        self.blocks = 0;
        self.histogram.fill((0, 0.0));
        self.absolute = (0, 0.0);
        self.lufs = None;
    }

    pub(super) fn push(&mut self, frame: Frame) {
        let weighted = self
            .high_pass
            .process(self.shelf.process(frame.map(f64::from)));
        self.energy += weighted[0] * weighted[0] + weighted[1] * weighted[1];
        self.frames += 1;
        if self.frames < self.step {
            return;
        }
        self.steps[self.blocks % 4] = self.energy / self.step as f64;
        self.energy = 0.0;
        self.frames = 0;
        self.blocks += 1;
        if self.blocks < 4 {
            return;
        }
        let power = self.steps.iter().sum::<f64>() * 0.25;
        let level = -0.691 + 10.0 * power.log10();
        let current =
            (level >= MIN).then(|| ((((level - MIN) * 10.0) as usize).min(BINS - 1), power));
        if let Some((bin, power)) = current {
            self.histogram[bin].0 += 1;
            self.histogram[bin].1 += power;
            self.absolute.0 += 1;
            self.absolute.1 += power;
        }
        if self.absolute.0 == 0 {
            self.lufs = None;
            self.absolute.1 = 0.0;
            return;
        }
        let absolute_level = -0.691 + 10.0 * (self.absolute.1 / self.absolute.0 as f64).log10();
        let gate = (((absolute_level - 10.0 - MIN) * 10.0).ceil() as usize).min(BINS - 1);
        let (count, energy) = self.histogram[gate..]
            .iter()
            .fold((0_u64, 0.0), |(count, energy), &(hits, power)| {
                (count + u64::from(hits), energy + power)
            });
        self.lufs = (count > 0).then(|| (-0.691 + 10.0 * (energy / count as f64).log10()) as f32);
    }
}
