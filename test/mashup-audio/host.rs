use automix_analyze::{SmallBeatThis, analyze_file};
use automix_store::Fingerprint;
use mashup_render::{Result, render};
use serde_json::json;
use std::fs::{self, File};
use std::path::Path;
use std::time::Instant;

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let start = Instant::now();
    let stats = match args.as_slice() {
        [mode, input, profile_path, models, id] if mode == "analyze" => {
            let input = Path::new(input);
            let fingerprint = Fingerprint::read(input)?;
            let checkpoints = Path::new(profile_path).with_extension("checkpoints");
            let mut analyzer = SmallBeatThis::with_checkpoints(Path::new(models), 2, checkpoints)?;
            let profile = analyze_file(
                input,
                id.clone(),
                fingerprint.sha256,
                fingerprint.bytes,
                &mut analyzer,
                |_| Ok(()),
            )?;
            serde_json::to_writer_pretty(File::create(profile_path)?, &profile)?;
            json!({"id": id, "duration": profile.duration_secs, "bpm": profile.bpm, "bpmConfidence": profile.bpm_confidence,
                "key": profile.key, "camelot": profile.camelot, "deep": profile.deep_status,
                "beats": profile.beats_secs.len(), "downbeats": profile.downbeats_secs.len() })
        }
        [mode, plan, output] if mode == "render" => {
            let plan = serde_json::from_reader(File::open(plan)?)?;
            let result = render(plan, Path::new(output), |_, _| Ok(true))?;
            serde_json::to_value(result)?
        }
        _ => return Err("usage: analyze INPUT PROFILE MODELS ID or render PLAN WAV".into()),
    };
    let status = fs::read_to_string("/proc/self/status").unwrap_or_default();
    let hwm = status
        .lines()
        .find_map(|line| line.strip_prefix("VmHWM:"))
        .and_then(|line| line.split_whitespace().next());
    println!(
        "{}",
        json!({"meters": stats, "wallSeconds": start.elapsed().as_secs_f64(), "peakRssKiB": hwm.and_then(|n| n.parse::<u64>().ok()) })
    );
    Ok(())
}
