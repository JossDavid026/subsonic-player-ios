use automix_core::Frame;
use std::f32::consts::TAU;

pub(super) const HOP: usize = 256;
const SIZE: usize = 2 * HOP;
const TREBLE_HZ: u32 = 8_000;

#[derive(Clone, Copy, Default)]
struct Complex {
    re: f32,
    im: f32,
}

impl Complex {
    fn power(self) -> f32 {
        self.re * self.re + self.im * self.im
    }

    fn scale(self, gain: f32) -> Self {
        Self {
            re: self.re * gain,
            im: self.im * gain,
        }
    }
}

struct Fft {
    roots: [Complex; HOP],
    reversed: [usize; SIZE],
}

impl Fft {
    fn new() -> Self {
        Self {
            roots: std::array::from_fn(|index| {
                let (im, re) = (-TAU * index as f32 / SIZE as f32).sin_cos();
                Complex { re, im }
            }),
            reversed: std::array::from_fn(|index: usize| {
                index.reverse_bits() >> (usize::BITS - SIZE.trailing_zeros())
            }),
        }
    }

    fn transform(&self, bins: &mut [Complex; SIZE], inverse: bool) {
        for (index, &reversed) in self.reversed.iter().enumerate() {
            if index < reversed {
                bins.swap(index, reversed);
            }
        }
        for stage in 1..=SIZE.trailing_zeros() {
            let span = 1 << stage;
            for pair in bins.chunks_exact_mut(span) {
                let (left, right) = pair.split_at_mut(span / 2);
                for (index, (left, right)) in left.iter_mut().zip(right).enumerate() {
                    let Complex { re, mut im } = self.roots[index * SIZE / span];
                    if inverse {
                        im = -im;
                    }
                    let re_rot = right.re * re - right.im * im;
                    let im_rot = right.re * im + right.im * re;
                    *right = Complex {
                        re: left.re - re_rot,
                        im: left.im - im_rot,
                    };
                    left.re += re_rot;
                    left.im += im_rot;
                }
            }
        }
        if inverse {
            for bin in bins {
                *bin = bin.scale(1.0 / SIZE as f32);
            }
        }
    }
}

/// A linked noise estimate with a smaller attenuation budget for treble.
pub(super) struct Spectral {
    fft: Fft,
    window: [f32; SIZE],
    previous: [Frame; HOP],
    raw_previous: [Frame; HOP],
    tail: [Frame; HOP],
    correction_tail: [Frame; HOP],
    floor: [f32; HOP + 1],
    first_treble_bin: usize,
}

impl Spectral {
    pub(super) fn new(rate: u32) -> Self {
        Self {
            fft: Fft::new(),
            window: std::array::from_fn(|i| (TAU * (i as f32 + 0.5) / (2 * SIZE) as f32).sin()),
            previous: [[0.0; 2]; HOP],
            raw_previous: [[0.0; 2]; HOP],
            tail: [[0.0; 2]; HOP],
            correction_tail: [[0.0; 2]; HOP],
            floor: [0.0; HOP + 1],
            first_treble_bin: (TREBLE_HZ as usize * SIZE).div_ceil(rate as usize),
        }
    }

    pub(super) fn reset(&mut self) {
        self.previous.fill([0.0; 2]);
        self.raw_previous.fill([0.0; 2]);
        self.tail.fill([0.0; 2]);
        self.correction_tail.fill([0.0; 2]);
        self.floor.fill(0.0);
    }

    pub(super) fn process(
        &mut self,
        input: &[Frame; HOP],
        raw: &[Frame; HOP],
        output: &mut [Frame; HOP],
        correction: &mut [Frame; HOP],
        enhance: bool,
    ) {
        if !enhance {
            *output = self.previous;
            self.previous = *input;
            return;
        }
        let mut bins: [[Complex; SIZE]; 2] = std::array::from_fn(|channel| {
            std::array::from_fn(|i| Complex {
                re: self.previous.iter().chain(input).nth(i).unwrap()[channel] * self.window[i],
                im: 0.0,
            })
        });
        for channel in &mut bins {
            self.fft.transform(channel, false);
        }
        for index in 0..=HOP {
            let power = (bins[0][index].power() + bins[1][index].power()) * 0.5;
            let floor = &mut self.floor[index];
            let bound = power.min(0.008);
            *floor += if bound < *floor { 0.15 } else { 0.002 } * (bound - *floor);
            let reduction = if index >= self.first_treble_bin {
                0.03
            } else {
                0.10
            };
            let gain = 1.0 - reduction * (*floor / (power + 1e-15)).min(1.0);
            for channel in &mut bins {
                channel[index] = channel[index].scale(gain);
                if index > 0 && index < HOP {
                    channel[SIZE - index] = channel[SIZE - index].scale(gain);
                }
            }
        }
        for (channel, spectrum) in bins.iter_mut().enumerate() {
            self.fft.transform(spectrum, true);
            let samples = std::array::from_fn(|i| {
                self.raw_previous.iter().chain(raw).nth(i).unwrap()[channel]
            });
            let repaired = self.declip(&samples);
            for i in 0..HOP {
                output[i][channel] = self.tail[i][channel] + spectrum[i].re * self.window[i];
                self.tail[i][channel] = spectrum[i + HOP].re * self.window[i + HOP];
                correction[i][channel] = self.correction_tail[i][channel] + repaired[i];
                self.correction_tail[i][channel] = repaired[i + HOP];
            }
        }
        self.previous = *input;
        self.raw_previous = *raw;
    }

    // Bounded analysis SPADE. The circular, full Fourier analysis operator is
    // a tight frame. Project back onto clean samples and clipping inequalities.
    fn declip(&self, samples: &[f32; SIZE]) -> [f32; SIZE] {
        let mut clipped = [false; SIZE];
        for (index, pair) in samples.windows(2).enumerate() {
            if pair[0].abs() >= 0.999 && (pair[0] - pair[1]).abs() <= 1.0 / 32768.0 {
                clipped[index] = true;
                clipped[index + 1] = true;
            }
        }
        if !clipped.contains(&true) {
            return [0.0; SIZE];
        }
        let observed: [f32; SIZE] = std::array::from_fn(|i| samples[i] * self.window[i]);
        let mut estimate = observed;
        let mut dual = [Complex::default(); SIZE];
        let mut bins = dual;
        let mut inverse = dual;
        let mut powers = [0.0; HOP + 1];
        for retained in [4, 8, 12, 16] {
            for i in 0..SIZE {
                bins[i] = Complex {
                    re: estimate[i],
                    im: 0.0,
                };
            }
            self.fft.transform(&mut bins, false);
            for i in 0..SIZE {
                bins[i].re += dual[i].re;
                bins[i].im += dual[i].im;
            }
            for i in 0..=HOP {
                powers[i] = bins[i].power();
            }
            let (_, threshold, _) =
                powers.select_nth_unstable_by(HOP - retained, |left, right| left.total_cmp(right));
            for (i, bin) in bins.iter_mut().enumerate() {
                if bin.power() < *threshold {
                    *bin = Complex::default();
                }
                inverse[i] = Complex {
                    re: bin.re - dual[i].re,
                    im: bin.im - dual[i].im,
                };
            }
            self.fft.transform(&mut inverse, true);
            for i in 0..SIZE {
                let limit = 0.25 * self.window[i];
                estimate[i] = if !clipped[i] {
                    observed[i]
                } else if observed[i].is_sign_positive() {
                    inverse[i].re.clamp(observed[i], observed[i] + limit)
                } else {
                    inverse[i].re.clamp(observed[i] - limit, observed[i])
                };
                inverse[i] = Complex {
                    re: estimate[i],
                    im: 0.0,
                };
            }
            self.fft.transform(&mut inverse, false);
            for i in 0..SIZE {
                dual[i].re += inverse[i].re - bins[i].re;
                dual[i].im += inverse[i].im - bins[i].im;
            }
        }
        std::array::from_fn(|i| (estimate[i] - observed[i]) * self.window[i])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_projection_expands_flat_peaks_only() {
        let spectral = Spectral::new(48_000);
        let samples = std::array::from_fn(|i| {
            (1.18 * (TAU * 4.0 * i as f32 / SIZE as f32).sin()).clamp(-1.0, 1.0)
        });
        let repair = spectral.declip(&samples);
        assert!(repair.iter().any(|sample| sample.abs() > 0.025));
        for (original, correction) in samples.into_iter().zip(repair) {
            if original.abs() < 0.999 {
                assert_eq!(correction, 0.0);
            } else {
                assert!(correction * original >= 0.0);
            }
        }
    }
}
