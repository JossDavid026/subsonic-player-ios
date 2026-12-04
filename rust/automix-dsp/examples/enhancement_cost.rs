use automix_dsp::enhancement::{
    Comparison, Enhancement, Hrtf, Settings, SpatialMode, hrtf_available,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

const RATE: u32 = 48_000;
const FRAMES: usize = 1024;

struct Counted;
static USED: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

#[global_allocator]
static ALLOCATOR: Counted = Counted;

unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let memory = unsafe { System.alloc(layout) };
        if !memory.is_null() {
            let live = USED.fetch_add(layout.size(), Relaxed) + layout.size();
            PEAK.fetch_max(live, Relaxed);
        }
        memory
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        USED.fetch_sub(layout.size(), Relaxed);
        unsafe { System.dealloc(pointer, layout) };
    }
}

#[cfg(all(
    target_pointer_width = "64",
    any(target_os = "linux", target_os = "android")
))]
fn thread_seconds() -> f64 {
    #[repr(C)]
    struct Timespec {
        seconds: i64,
        nanoseconds: i64,
    }
    unsafe extern "C" {
        fn clock_gettime(clock: i32, time: *mut Timespec) -> i32;
    }
    let mut time = Timespec {
        seconds: 0,
        nanoseconds: 0,
    };
    assert_eq!(unsafe { clock_gettime(3, &mut time) }, 0);
    time.seconds as f64 + time.nanoseconds as f64 / 1e9
}

#[cfg(not(all(
    target_pointer_width = "64",
    any(target_os = "linux", target_os = "android")
)))]
fn thread_seconds() -> f64 {
    f64::NAN
}

fn main() {
    let mut arguments = std::env::args().skip(1);
    let mode = arguments.next().unwrap_or_else(|| "soft".to_owned());
    let input = arguments.next().unwrap_or_default();
    let settings = match mode.as_str() {
        "off" => Settings::default(),
        "enhance" => Settings {
            enhance: true,
            ..Settings::default()
        },
        "soft" | "clipped" => Settings {
            enhance: true,
            spatial: SpatialMode::Soft,
            ..Settings::default()
        },
        "kemar" | "ku100" | "cipic" => {
            assert!(hrtf_available(), "This build has no measured HRTF banks");
            Settings {
                enhance: arguments.next().as_deref() != Some("--spatial-only"),
                spatial: SpatialMode::Immersive,
                hrtf: match mode.as_str() {
                    "cipic" => Hrtf::Cipic,
                    "ku100" => Hrtf::Ku100,
                    _ => Hrtf::Kemar,
                },
                comparison: Comparison::Effects,
            }
        }
        _ => panic!("Use off, enhance, soft, clipped, kemar, ku100, or cipic"),
    };
    let bytes =
        std::fs::read(input).expect("Pass a 48 kHz stereo signed 16-bit little-endian PCM fixture");
    let fixture: Vec<[f32; 2]> = bytes
        .chunks_exact(4)
        .map(|frame| {
            let ear = |i: usize| f32::from(i16::from_le_bytes([frame[i], frame[i + 1]])) / 32768.0;
            [ear(0), ear(2)]
        })
        .collect();
    assert!(fixture.len() >= FRAMES);
    let loops = 180 * RATE as usize / FRAMES;
    let mut nanos = Vec::with_capacity(loops);
    let baseline = USED.load(Relaxed);
    PEAK.store(baseline, Relaxed);
    let mut dsp = Box::new(Enhancement::new(RATE).unwrap());
    let mut block = [[0.0; 2]; FRAMES];
    let mut cpu = 0.0;
    for (index, frames) in fixture.chunks_exact(FRAMES).cycle().take(loops).enumerate() {
        for (output, frame) in block.iter_mut().zip(frames) {
            *output = if mode == "clipped" {
                frame.map(|s| (s * 4.0).clamp(-1.0, 1.0))
            } else {
                *frame
            };
        }
        let start = Instant::now();
        let thread_start = thread_seconds();
        dsp.process(black_box(&mut block), settings).unwrap();
        black_box(&block);
        let thread_end = thread_seconds();
        if index > 0 {
            cpu += thread_end - thread_start;
        }
        nanos.push(start.elapsed().as_nanos());
    }
    let peak = PEAK.load(Relaxed) - baseline;
    nanos.sort_unstable();
    let audio_seconds = loops as f64 * FRAMES as f64 / f64::from(RATE);
    let rss = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let peak_rss = rss
        .lines()
        .find(|line| line.starts_with("VmHWM:"))
        .unwrap_or("VmHWM n/a");
    let latency_ms = |rate, comparison| {
        let mut dsp = Enhancement::new(rate).unwrap();
        let settings = Settings {
            comparison,
            ..settings
        };
        let mut block = [[0.0; 2]; FRAMES];
        // Warm the wet path before measuring steady-state latency.
        for _ in 0..3 {
            dsp.process(&mut block, settings).unwrap();
        }
        block.fill([0.0; 2]);
        block[0] = [0.2; 2];
        dsp.process(&mut block, settings).unwrap();
        let peak = |frame: &[f32; 2]| frame[0].abs().max(frame[1].abs());
        let (arrival, _) = block
            .iter()
            .enumerate()
            .max_by(|(_, left), (_, right)| peak(left).total_cmp(&peak(right)))
            .unwrap();
        1000.0 * arrival as f64 / f64::from(rate)
    };
    println!(
        "{mode} enhance={} audio={audio_seconds:.2}s CPU={:.2}% of one core p99={:.3}ms/block budget={:.3}ms heap_peak={peak}B A_delay_48k={:.2}ms B_delay_48k={:.2}ms A_delay_44k={:.2}ms B_delay_44k={:.2}ms {peak_rss}",
        settings.enhance,
        100.0 * cpu / audio_seconds,
        nanos[loops * 99 / 100] as f64 / 1e6,
        1e3 * FRAMES as f64 / f64::from(RATE),
        latency_ms(RATE, Comparison::Original),
        latency_ms(RATE, Comparison::Effects),
        latency_ms(44_100, Comparison::Original),
        latency_ms(44_100, Comparison::Effects)
    );
}
