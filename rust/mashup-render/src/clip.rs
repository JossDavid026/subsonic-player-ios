use crate::stretch::Stretched;
use crate::{BLOCK, RATE, Result, finite_frame, sample_position};
use automix_codec::PcmFile;
use automix_core::Frame;
use automix_dsp::equal_power;
#[cfg(target_pointer_width = "64")]
use automix_stems::{StemMix, StemReader};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClipSpec {
    source_path: PathBuf,
    stem_directory: Option<PathBuf>,
    stem: Stem,
    source_start_seconds: f64,
    duration_seconds: f64,
    timeline_start_seconds: f64,
    playback_rate: f64,
    pitch_semitones: f32,
    gain_db: f32,
    fade_in_seconds: f64,
    fade_out_seconds: f64,
    #[serde(default)]
    automation: Vec<AutomationPoint>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Stem {
    Mix,
    Instrumental,
    Drums,
    Bass,
    Other,
    Vocals,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutomationPoint {
    time_seconds: f64,
    gain_db: f32,
}

pub(crate) struct PreparedClip {
    index: usize,
    source_path: PathBuf,
    stem_directory: Option<PathBuf>,
    stem: Stem,
    source_start: usize,
    source_frames: usize,
    start: usize,
    end: usize,
    pitch: f32,
    gain: f32,
    fade_in: usize,
    fade_out: usize,
    automation: Vec<(usize, f32)>,
}

impl ClipSpec {
    pub(crate) fn prepare(self, index: usize, project_frames: usize) -> Result<PreparedClip> {
        if !(0.88..=1.12).contains(&self.playback_rate)
            || !(-2.0..=2.0).contains(&self.pitch_semitones)
        {
            return Err("Velocidad o transposición fuera de rango".into());
        }
        if self.duration_seconds <= 0.0 || self.source_path.as_os_str().is_empty() {
            return Err("Falta el audio o la duración del clip".into());
        }
        let source_start = sample_position(self.source_start_seconds)?;
        let start = sample_position(self.timeline_start_seconds)?;
        let end = sample_position(self.timeline_start_seconds + self.duration_seconds)?;
        if end <= start || end > project_frames {
            return Err("El intervalo del clip queda fuera de la mezcla".into());
        }
        let length = end - start;
        let source_frames = (length as f64 * self.playback_rate).round() as usize;
        source_start
            .checked_add(source_frames)
            .ok_or("El intervalo del clip queda fuera de la fuente")?;
        let fade_in = sample_position(self.fade_in_seconds)?;
        let fade_out = sample_position(self.fade_out_seconds)?;
        if self.fade_in_seconds > self.duration_seconds
            || self.fade_out_seconds > self.duration_seconds
        {
            return Err("El fundido excede la duración del clip".into());
        }
        validate_gain(self.gain_db)?;
        let mut automation: Vec<(usize, f32)> = Vec::with_capacity(self.automation.len());
        let mut previous_time = None;
        for point in self.automation {
            validate_gain(point.gain_db)?;
            let frame = sample_position(point.time_seconds)?.min(length);
            if point.time_seconds > self.duration_seconds
                || previous_time.is_some_and(|time| time >= point.time_seconds)
            {
                return Err("Los puntos de ganancia deben estar ordenados dentro del clip".into());
            }
            previous_time = Some(point.time_seconds);
            if let Some(previous) = automation.last_mut().filter(|previous| previous.0 == frame) {
                previous.1 = point.gain_db;
            } else {
                automation.push((frame, point.gain_db));
            }
        }
        if self.stem != Stem::Mix
            && self
                .stem_directory
                .as_ref()
                .is_none_or(|path| path.as_os_str().is_empty())
        {
            return Err("Faltan los stems preparados para este clip".into());
        }
        Ok(PreparedClip {
            index,
            source_path: self.source_path,
            stem_directory: self.stem_directory,
            stem: self.stem,
            source_start,
            source_frames,
            start,
            end,
            pitch: self.pitch_semitones,
            gain: self.gain_db,
            fade_in: fade_in.min(length),
            fade_out: fade_out.min(length),
            automation,
        })
    }
}

fn validate_gain(db: f32) -> Result<()> {
    if !(-120.0..=24.0).contains(&db) {
        return Err("Ganancia fuera de rango".into());
    }
    Ok(())
}

impl PreparedClip {
    pub(crate) fn start(&self) -> usize {
        self.start
    }

    pub(crate) fn open(self) -> Result<Clip> {
        let index = self.index;
        self.open_reader().map_err(|error| clip_error(index, error))
    }

    fn open_reader(self) -> Result<Clip> {
        let mut input = ClipInput::open(&self)?;
        let stretch = (self.source_frames != self.end - self.start || self.pitch != 0.0)
            .then(|| {
                Stretched::new(
                    &mut input,
                    self.source_frames,
                    self.end - self.start,
                    self.pitch,
                    self.stem == Stem::Vocals,
                )
            })
            .transpose()?;
        let volume = 10.0_f32.powf(self.gain / 20.0);
        Ok(Clip {
            spec: self,
            input,
            stretch,
            volume,
            automation_cursor: 0,
        })
    }
}

pub(crate) fn clip_error(
    index: usize,
    error: Box<dyn std::error::Error + Send + Sync>,
) -> Box<dyn std::error::Error + Send + Sync> {
    format!("Clip {}: {error}", index + 1).into()
}

pub(crate) struct Clip {
    spec: PreparedClip,
    input: ClipInput,
    stretch: Option<Stretched>,
    volume: f32,
    automation_cursor: usize,
}

impl Clip {
    pub(crate) fn end(&self) -> usize {
        self.spec.end
    }

    pub(crate) fn mix_into(
        &mut self,
        start: usize,
        bus: &mut [Frame],
        scratch: &mut [Frame],
    ) -> Result<()> {
        let from = self.spec.start.max(start) - start;
        let to = (self.spec.end - start).min(bus.len());
        let output = &mut scratch[..to - from];
        match &mut self.stretch {
            Some(stretch) => stretch.read(&mut self.input, output),
            None => self.input.read(output),
        }
        .map_err(|error| clip_error(self.spec.index, error))?;

        let offset = start + from - self.spec.start;
        let length = self.spec.end - self.spec.start;
        for (i, (mixed, input)) in bus[from..to].iter_mut().zip(output).enumerate() {
            let position = offset + i;
            let mut gain = self.volume * self.automated_gain(position);
            if position < self.spec.fade_in {
                gain *= equal_power(position as u64, self.spec.fade_in as u64)[1];
            }
            let remaining = length - 1 - position;
            if remaining < self.spec.fade_out {
                gain *= equal_power(remaining as u64, self.spec.fade_out as u64)[1];
            }
            for (sum, sample) in mixed.iter_mut().zip(finite_frame(*input)) {
                *sum += gain * sample;
            }
        }
        Ok(())
    }

    fn automated_gain(&mut self, frame: usize) -> f32 {
        let points = &self.spec.automation;
        if points.is_empty() {
            return 1.0;
        }
        while points
            .get(self.automation_cursor + 1)
            .is_some_and(|point| point.0 <= frame)
        {
            self.automation_cursor += 1;
        }
        let (start, start_db) = points[self.automation_cursor];
        let gain = match points.get(self.automation_cursor + 1) {
            Some(&(end, end_db)) if frame > start => {
                start_db + (end_db - start_db) * ((frame - start) as f32 / (end - start) as f32)
            }
            _ => start_db,
        };
        10.0_f32.powf(gain / 20.0)
    }
}

pub(crate) struct ClipInput {
    kind: InputKind,
    position: usize,
}

enum InputKind {
    Mix(Box<PcmFile>),
    #[cfg(target_pointer_width = "64")]
    Separated(Box<Separated>),
}

impl ClipInput {
    fn open(clip: &PreparedClip) -> Result<Self> {
        let kind = if clip.stem == Stem::Mix {
            InputKind::Mix(Box::new(PcmFile::open(&clip.source_path, RATE)?))
        } else {
            Self::separated(
                clip.stem_directory.as_deref(),
                &clip.source_path,
                &clip.stem,
            )?
        };
        Ok(Self {
            kind,
            position: clip.source_start,
        })
    }

    #[cfg(target_pointer_width = "64")]
    fn separated(directory: Option<&Path>, original: &Path, stem: &Stem) -> Result<InputKind> {
        let directory = directory.ok_or("Faltan los stems preparados para este clip")?;
        let selected = match stem {
            Stem::Drums => 1,
            Stem::Bass => 2,
            Stem::Other => 4,
            Stem::Vocals | Stem::Instrumental => 8,
            Stem::Mix => unreachable!("mix uses the original file"),
        };
        Ok(InputKind::Separated(Box::new(Separated {
            reader: StemReader::open_source(directory, Some(original))?,
            muted: StemMix::new([0; 4], selected)?,
            unity: StemMix::new([0; 4], 0)?,
            subtract: *stem != Stem::Instrumental,
            scratch: [[0.0; 2]; BLOCK],
        })))
    }

    #[cfg(not(target_pointer_width = "64"))]
    fn separated(_: Option<&Path>, _: &Path, _: &Stem) -> Result<InputKind> {
        Err("Los stems de Mashup requieren Android de 64 bits".into())
    }

    pub(crate) fn read(&mut self, mut output: &mut [Frame]) -> Result<()> {
        while !output.is_empty() {
            let count = output.len().min(BLOCK);
            let (block, remainder) = output.split_at_mut(count);
            match &mut self.kind {
                InputKind::Mix(input) => input.read_at(self.position, block)?,
                #[cfg(target_pointer_width = "64")]
                InputKind::Separated(input) => input.read_at(self.position, block)?,
            }
            for frame in block {
                *frame = finite_frame(*frame);
            }
            self.position += count;
            output = remainder;
        }
        Ok(())
    }
}

#[cfg(target_pointer_width = "64")]
struct Separated {
    reader: StemReader,
    muted: StemMix,
    unity: StemMix,
    subtract: bool,
    scratch: [Frame; BLOCK],
}

#[cfg(target_pointer_width = "64")]
impl Separated {
    fn read_at(&mut self, start: usize, output: &mut [Frame]) -> Result<()> {
        let start = start as u64;
        output.fill([f32::NAN; 2]);
        self.reader.pcm_float(start, RATE, self.muted, output)?;
        if self.subtract {
            let original = &mut self.scratch[..output.len()];
            original.fill([f32::NAN; 2]);
            self.reader.pcm_float(start, RATE, self.unity, original)?;
            // Both passes use the same original and stem clock, so the residual cancels.
            for (frame, original) in output.iter_mut().zip(original) {
                *frame = [original[0] - frame[0], original[1] - frame[1]];
            }
        }
        let valid = output
            .iter()
            .position(|frame| !frame[0].is_finite() || !frame[1].is_finite())
            .unwrap_or(output.len());
        if output.len() - valid > 2
            || output[valid..]
                .iter()
                .any(|frame| frame[0].is_finite() || frame[1].is_finite())
        {
            return Err("Los stems terminan antes del intervalo solicitado".into());
        }
        output[valid..].fill([0.0; 2]);
        Ok(())
    }
}
