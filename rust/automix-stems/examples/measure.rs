use std::num::NonZeroUsize;
use std::path::Path;
use std::time::Instant;

fn main() -> automix_stems::Result<()> {
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    let [model, audio, cache, threads, options @ ..] = arguments.as_slice() else {
        return Err(
            "Uso: measure MODELO.onnx AUDIO DIRECTORIO_VACÍO HILOS [auto|xnnpack|nnapi [PERFIL]]"
                .into(),
        );
    };
    let cache = Path::new(cache);
    if cache.exists() {
        return Err("Usa un directorio nuevo para medir una inferencia sin caché".into());
    }
    let start = Instant::now();
    let control = automix_stems::Control::new()?;
    #[cfg(feature = "benchmark")]
    let control = match options {
        [] => control.with_benchmark(false, None),
        [provider] if provider == "auto" => {
            control.set_nnapi_preference(true);
            control
        }
        [provider] | [provider, _] => {
            let nnapi = match provider.as_str() {
                "xnnpack" => false,
                "nnapi" => true,
                _ => return Err("Usa el proveedor auto, xnnpack o nnapi".into()),
            };
            control.with_benchmark(nnapi, options.get(1).map(Into::into))
        }
        _ => return Err("Usa [auto|xnnpack|nnapi [PERFIL]]".into()),
    };
    #[cfg(not(feature = "benchmark"))]
    if !options.is_empty() {
        return Err(
            "Compila con --features benchmark para elegir proveedor o activar el perfil".into(),
        );
    }
    let prepared = automix_stems::prepare(
        Path::new(audio),
        cache,
        Path::new(model),
        threads.parse::<NonZeroUsize>()?,
        &control,
        usize::MAX,
        |done, total| {
            eprintln!(
                "chunk={done}/{total} elapsed={:.3}s",
                start.elapsed().as_secs_f64()
            )
        },
    )?;
    let elapsed = start.elapsed().as_secs_f64();
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let peak = status
        .lines()
        .find(|line| line.starts_with("VmHWM:"))
        .unwrap_or("VmHWM unavailable");
    println!(
        "audio={:.3}s elapsed={elapsed:.3}s RTF={:.3} inferred={}/{} {peak}",
        prepared.seconds,
        elapsed / prepared.seconds,
        prepared.inferred,
        prepared.chunks
    );
    println!(
        "engine={} reason={}",
        prepared.backend.engine(),
        prepared.backend.reason
    );
    Ok(())
}
