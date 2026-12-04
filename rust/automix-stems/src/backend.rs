use crate::{Result, scnet::StemFrame};
use ort::session::Session;
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

pub(crate) const OUTPUT_TOLERANCE: f32 = 1e-6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Engine {
    Cache,
    None,
    Cpu,
    Xnnpack,
    Nnapi,
    Mixed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BackendReport {
    engine: Engine,
    pub reason: &'static str,
}

impl BackendReport {
    pub fn engine(&self) -> &'static str {
        match self.engine {
            Engine::Cache => "cache",
            Engine::None => "none",
            Engine::Cpu => "cpu",
            Engine::Xnnpack => "xnnpack",
            Engine::Nnapi => "nnapi",
            Engine::Mixed => "mixed",
        }
    }

    pub(crate) fn new(engine: Engine, reason: &'static str) -> Self {
        Self { engine, reason }
    }

    pub(crate) fn cache() -> Self {
        Self::new(Engine::Cache, "cache_hit")
    }

    pub(crate) fn record(&mut self, block: Self) {
        if matches!(self.engine, Engine::Cache | Engine::None) || self.engine == block.engine {
            *self = block;
        } else if block.engine != Engine::None {
            *self = Self::new(Engine::Mixed, block.reason);
        }
    }

    pub(crate) fn with_reused_blocks(self, reused: usize) -> Self {
        if reused == 0 {
            return self;
        }
        let reason = match self.engine {
            Engine::Cpu => "resumed_cpu",
            Engine::Xnnpack => "resumed_xnnpack",
            Engine::Nnapi => "resumed_nnapi",
            Engine::None => "resumed_constant_audio",
            Engine::Cache | Engine::Mixed => return self,
        };
        Self::new(Engine::Mixed, reason)
    }
}

pub(crate) fn faster(candidate: Duration, reference: Duration) -> bool {
    // A small margin keeps scheduler noise from selecting a slower backend.
    candidate.as_nanos() * 100 <= reference.as_nanos() * 95 && !reference.is_zero()
}

pub(crate) fn equivalent(
    a: &[StemFrame],
    b: &[StemFrame],
    check: impl Fn() -> Result<()>,
) -> Result<bool> {
    if a.len() != b.len() {
        return Ok(false);
    }
    for (a, b) in a.chunks(4096).zip(b.chunks(4096)) {
        check()?;
        for (a, b) in a.iter().flatten().zip(b.iter().flatten()) {
            let error = (a - b).abs();
            if !error.is_finite() || error > OUTPUT_TOLERANCE {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

type ProbeRejections = HashMap<(PathBuf, NonZeroUsize), &'static str>;

fn rejections() -> &'static Mutex<ProbeRejections> {
    static REJECTIONS: OnceLock<Mutex<ProbeRejections>> = OnceLock::new();
    REJECTIONS.get_or_init(Mutex::default)
}

pub(crate) fn rejection(model: &Path, threads: NonZeroUsize) -> Option<&'static str> {
    rejections()
        .lock()
        .ok()?
        .get(&(model.to_owned(), threads))
        .copied()
}

pub(crate) fn reject(model: &Path, threads: NonZeroUsize, reason: &'static str) {
    if let Ok(mut rejected) = rejections().lock() {
        rejected.insert((model.to_owned(), threads), reason);
    }
}

// The provider list only indicates registration. The probe's runtime trace
// shows whether the model actually ran any nodes through NNAPI.
pub(crate) struct ProbeProfile(PathBuf);

impl ProbeProfile {
    pub(crate) fn new(directory: &Path) -> Result<Self> {
        static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
        loop {
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let path = directory.join(format!(".nnapi-{}-{id}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.into()),
            }
        }
    }

    pub(crate) fn prefix(&self) -> PathBuf {
        self.0.join("profile")
    }

    pub(crate) fn delegated(&self, session: &mut Session) -> Result<bool> {
        let path = session.end_profiling()?;
        let profile = File::open(path)?;
        nnapi_nodes(std::io::BufReader::new(profile))
    }
}

impl Drop for ProbeProfile {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn nnapi_nodes(profile: impl std::io::Read) -> Result<bool> {
    #[derive(Deserialize)]
    struct Event {
        cat: String,
        args: EventArgs,
    }

    #[derive(Deserialize)]
    struct EventArgs {
        provider: Option<String>,
    }

    let events: Vec<Event> = serde_json::from_reader(profile)?;
    Ok(events.iter().any(|event| {
        event.cat == "Node" && event.args.provider.as_deref() == Some("NnapiExecutionProvider")
    }))
}

#[cfg(not(target_os = "android"))]
pub(crate) fn nnapi_device() -> std::result::Result<(), &'static str> {
    Err("unsupported")
}

#[cfg(target_os = "android")]
pub(crate) fn nnapi_device() -> std::result::Result<(), &'static str> {
    use ort::ep::{ExecutionProvider, NNAPI};
    use std::ffi::{CStr, c_char, c_void};
    use std::ptr;
    use std::sync::OnceLock;

    fn property(name: &CStr) -> String {
        let mut value = [0; libc::PROP_VALUE_MAX as usize];
        // Android guarantees a nul-terminated value fitting PROP_VALUE_MAX.
        unsafe { libc::__system_property_get(name.as_ptr(), value.as_mut_ptr()) };
        unsafe { CStr::from_ptr(value.as_ptr()) }
            .to_string_lossy()
            .into_owned()
    }

    fn discover() -> std::result::Result<(), &'static str> {
        if property(c"ro.build.version.sdk")
            .parse::<u32>()
            .unwrap_or(0)
            < 29
        {
            return Err("unsupported");
        }
        if property(c"ro.kernel.qemu") == "1" || property(c"ro.boot.qemu") == "1" {
            return Err("no_accelerator");
        }
        if !NNAPI::default().is_available().unwrap_or(false) {
            return Err("unavailable");
        }

        type GetDeviceCount = unsafe extern "C" fn(*mut u32) -> i32;
        type GetDevice = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
        type GetDeviceType = unsafe extern "C" fn(*const c_void, *mut i32) -> i32;
        type GetDeviceName = unsafe extern "C" fn(*const c_void, *mut *const c_char) -> i32;
        const DEVICE_GPU: i32 = 3;
        const DEVICE_ACCELERATOR: i32 = 4;

        // Resolve the Android 10 symbols at runtime so the library still
        // loads on the Android 7 minimum supported by the player.
        let library = unsafe { libloading::Library::new("libneuralnetworks.so") }
            .map_err(|_| "unavailable")?;
        let count = unsafe { library.get::<GetDeviceCount>(b"ANeuralNetworks_getDeviceCount") }
            .map_err(|_| "unavailable")?;
        let get_device = unsafe { library.get::<GetDevice>(b"ANeuralNetworks_getDevice") }
            .map_err(|_| "unavailable")?;
        let get_type = unsafe { library.get::<GetDeviceType>(b"ANeuralNetworksDevice_getType") }
            .map_err(|_| "unavailable")?;
        let get_name = unsafe { library.get::<GetDeviceName>(b"ANeuralNetworksDevice_getName") }
            .map_err(|_| "unavailable")?;
        let mut devices = 0;
        if unsafe { count(&mut devices) } != 0 {
            return Err("unavailable");
        }
        for index in 0..devices {
            let mut device = ptr::null_mut();
            if unsafe { get_device(index, &mut device) } != 0 || device.is_null() {
                continue;
            }
            let mut kind = 0;
            if unsafe { get_type(device, &mut kind) } != 0
                || !matches!(kind, DEVICE_GPU | DEVICE_ACCELERATOR)
            {
                continue;
            }
            let mut name = ptr::null();
            if unsafe { get_name(device, &mut name) } != 0 || name.is_null() {
                continue;
            }
            let name = unsafe { CStr::from_ptr(name) }.to_string_lossy();
            if !name.contains("sample") && name != "nnapi-reference" {
                return Ok(());
            }
        }
        Err("no_accelerator")
    }

    static CAPABILITY: OnceLock<std::result::Result<(), &'static str>> = OnceLock::new();
    *CAPABILITY.get_or_init(discover)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn requires_a_measurable_speed_improvement() {
        let reference = Duration::from_millis(1000);
        assert!(faster(Duration::from_millis(950), reference));
        assert!(!faster(Duration::from_millis(951), reference));
        assert!(!faster(reference, reference));
        assert!(!faster(Duration::ZERO, Duration::ZERO));
    }

    #[test]
    fn rejects_numeric_differences_beyond_the_tolerance_and_invalid_audio() {
        let reference = [[0.0; 8]; 2];
        let mut candidate = reference;
        candidate[1][7] = OUTPUT_TOLERANCE;
        assert!(equivalent(&reference, &candidate, || Ok(())).unwrap());
        candidate[1][7] = -1.001 * OUTPUT_TOLERANCE;
        assert!(!equivalent(&reference, &candidate, || Ok(())).unwrap());
        candidate[1][7] = f32::NAN;
        assert!(!equivalent(&reference, &candidate, || Ok(())).unwrap());
        assert!(!equivalent(&reference, &candidate[..1], || Ok(())).unwrap());
        assert!(equivalent(&reference, &candidate, || Err(crate::Interrupted.into())).is_err());
    }

    #[test]
    fn reports_mixed_when_persisted_audio_uses_multiple_engines() {
        let mut report = BackendReport::cache();
        report.record(BackendReport::new(Engine::Nnapi, "validated"));
        report.record(BackendReport::new(Engine::Xnnpack, "inference_failed"));
        report.record(BackendReport::new(Engine::None, "constant_audio"));
        report.record(BackendReport::new(Engine::Xnnpack, "inference_failed"));
        assert_eq!(report.engine(), "mixed");
        assert_eq!(report.reason, "inference_failed");
        assert_eq!(report.with_reused_blocks(4), report);
    }

    #[test]
    fn distinguishes_full_cache_hits_from_partial_resumes() {
        let cached = BackendReport::cache();
        assert_eq!(cached.with_reused_blocks(3), cached);
        let resumed = BackendReport::new(Engine::Xnnpack, "disabled").with_reused_blocks(1);
        assert_eq!(resumed.engine(), "mixed");
        assert_eq!(resumed.reason, "resumed_xnnpack");
    }

    #[test]
    fn requires_an_executed_nnapi_node() {
        let reference = br#"[{"cat":"Node","args":{"provider":"CPUExecutionProvider"}}]"#;
        let candidate = br#"[{"cat":"Session","args":{}},{"cat":"Node","args":{"provider":"NnapiExecutionProvider"}}]"#;
        assert!(!nnapi_nodes(&reference[..]).unwrap());
        assert!(nnapi_nodes(&candidate[..]).unwrap());
        assert!(nnapi_nodes(&b"["[..]).is_err());
    }
}
