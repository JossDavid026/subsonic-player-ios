use automix_analyze::{SmallBeatThis, analyze_file};
use std::error::Error;
use std::path::Path;
use std::time::Instant;

fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    let input = std::env::args()
        .nth(1)
        .ok_or("usage: analyze AUDIO [MODEL_DIR]")?;
    let directory = std::env::args().nth(2).unwrap_or_else(|| "models".into());
    let path = Path::new(&input);
    let started = Instant::now();
    let mut estimator = SmallBeatThis::open(Path::new(&directory))?;
    let analysis = analyze_file(
        path,
        input.clone(),
        String::new(),
        path.metadata()?.len(),
        &mut estimator,
        |quick| {
            eprintln!(
                "quick_seconds={:.4} basic={:?}",
                started.elapsed().as_secs_f64(),
                quick.basic_status
            );
            Ok(())
        },
    )?;
    let elapsed = started.elapsed().as_secs_f64();
    println!(
        "audio_seconds={:.3} elapsed_seconds={:.4} seconds_per_minute={:.3} bpm={:?} bpm_confidence={:.3} key={:?} camelot={:?} beats={} downbeats={} deep={:?}",
        analysis.duration_secs,
        elapsed,
        elapsed * 60.0 / analysis.duration_secs,
        analysis.bpm,
        analysis.bpm_confidence,
        analysis.key,
        analysis.camelot,
        analysis.beats_secs.len(),
        analysis.downbeats_secs.len(),
        analysis.deep_status,
    );
    if let Ok(status) = std::fs::read_to_string("/proc/self/status")
        && let Some(peak_rss) = status.lines().find(|line| line.starts_with("VmHWM:"))
    {
        println!("{peak_rss}");
    }
    Ok(())
}
