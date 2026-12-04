use crate::{BeatGrid, BeatModel, BeatSession, Result};
use beat_this::BeatThis;
use std::{
    fs::{self, File},
    io::BufReader,
    path::Path,
};

// Attention memory grows quadratically with sequence length. Give each
// prediction two seconds of context on each side and emit only its center.
const STEP_SECONDS: usize = 10;
const CONTEXT_SECONDS: usize = 2;

pub(super) struct SegmentedBeatSession<'a> {
    model: &'a mut BeatThis<BeatModel>,
    rate: u32,
    samples: Vec<f32>,
    base: usize,
    next: usize,
    grid: BeatGrid,
    checkpoints: Option<&'a Path>,
}

impl<'a> SegmentedBeatSession<'a> {
    pub fn new(
        model: &'a mut BeatThis<BeatModel>,
        rate: u32,
        checkpoints: Option<&'a Path>,
    ) -> Self {
        Self {
            model,
            rate,
            samples: Vec::with_capacity((STEP_SECONDS + 2 * CONTEXT_SECONDS) * rate as usize),
            base: 0,
            next: 0,
            grid: BeatGrid::default(),
            checkpoints,
        }
    }

    fn prediction(&mut self) -> Result<BeatGrid> {
        let path = self
            .checkpoints
            .map(|directory| directory.join(format!("{}-{}.json", self.rate, self.next)));
        if let Some(path) = &path
            && let Ok(file) = File::open(path)
            && let Ok(grid) = serde_json::from_reader(BufReader::new(file))
        {
            return Ok(grid);
        }
        let prediction = self.model.analyze_audio(&self.samples, self.rate)?;
        let grid = BeatGrid {
            beats: prediction.beats,
            downbeats: prediction.downbeats,
        };
        if let Some(path) = path {
            let staging = path.with_extension("part");
            // The model result remains usable if Android has reclaimed the cache.
            let _ = (|| -> Result<()> {
                let mut file = File::create(&staging)?;
                serde_json::to_writer(&mut file, &grid)?;
                file.sync_all()?;
                fs::rename(&staging, path)?;
                Ok(())
            })();
        }
        Ok(grid)
    }

    fn predict(&mut self) -> Result<()> {
        let rate = self.rate as usize;
        let end = self.next + STEP_SECONDS * rate;
        let analysis = self.prediction()?;
        let offset = self.base as f32 / self.rate as f32;
        let lower = self.next as f32 / self.rate as f32;
        let upper = end as f32 / self.rate as f32;
        for beat in analysis.beats {
            let time = offset + beat;
            if !(lower..upper).contains(&time)
                || self
                    .grid
                    .beats
                    .last()
                    .is_some_and(|last| time - last < 0.18)
            {
                continue;
            }
            self.grid.beats.push(time);
            if analysis
                .downbeats
                .binary_search_by(|downbeat| downbeat.total_cmp(&beat))
                .is_ok()
            {
                self.grid.downbeats.push(time);
            }
        }
        self.next = end;
        let new_base = (end - CONTEXT_SECONDS * rate).min(self.base + self.samples.len());
        self.samples.drain(..new_base - self.base);
        self.base = new_base;
        Ok(())
    }
}

impl BeatSession for SegmentedBeatSession<'_> {
    fn push(&mut self, mut input: &[f32]) -> Result<()> {
        while !input.is_empty() {
            let limit =
                self.next + (STEP_SECONDS + CONTEXT_SECONDS) * self.rate as usize - self.base;
            let count = (limit - self.samples.len()).min(input.len());
            self.samples.extend_from_slice(&input[..count]);
            input = &input[count..];
            if self.samples.len() == limit {
                self.predict()?;
            }
        }
        Ok(())
    }

    fn finish(mut self: Box<Self>) -> Result<BeatGrid> {
        while self.next < self.base + self.samples.len() {
            self.predict()?;
        }
        Ok(self.grid)
    }
}
