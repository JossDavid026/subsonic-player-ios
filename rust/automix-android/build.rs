use std::{env, path::PathBuf, process::Command};

fn main() {
    if env::var_os("CARGO_FEATURE_WHISPER").is_none() {
        return;
    }
    let target_os = env::var("CARGO_CFG_TARGET_OS").expect("target OS");
    let arch = env::var("CARGO_CFG_TARGET_ARCH").expect("target architecture");
    if target_os != "android" || !matches!(arch.as_str(), "aarch64" | "x86_64") {
        return;
    }
    println!("cargo:rerun-if-changed=whisper");
    println!("cargo:rerun-if-env-changed=ANDROID_NDK_HOME");
    let ndk = PathBuf::from(env::var_os("ANDROID_NDK_HOME").expect("Android NDK for Whisper"));
    let build = PathBuf::from(env::var_os("OUT_DIR").expect("build directory")).join("whisper");
    let abi = if arch == "aarch64" {
        "arm64-v8a"
    } else {
        "x86_64"
    };
    let configure = Command::new("cmake")
        .args(["-S", "whisper", "-B"])
        .arg(&build)
        .arg(format!(
            "-DCMAKE_ARCHIVE_OUTPUT_DIRECTORY={}",
            build.display()
        ))
        .arg(format!(
            "-DCMAKE_TOOLCHAIN_FILE={}",
            ndk.join("build/cmake/android.toolchain.cmake").display()
        ))
        .arg(format!("-DANDROID_ABI={abi}"))
        .args([
            "-DCMAKE_BUILD_TYPE=Release",
            "-DANDROID_PLATFORM=android-24",
            "-DANDROID_STL=c++_shared",
            "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
        ])
        .status()
        .expect("run Whisper CMake configuration");
    assert!(configure.success(), "Whisper CMake configuration failed");
    let parallel = env::var("NUM_JOBS")
        .ok()
        .and_then(|jobs| jobs.parse::<usize>().ok())
        .unwrap_or(2)
        .clamp(1, 4)
        .to_string();
    let compile = Command::new("cmake")
        .arg("--build")
        .arg(&build)
        .args([
            "--config",
            "Release",
            "--target",
            "subsonic_whisper",
            "--parallel",
            &parallel,
        ])
        .status()
        .expect("run Whisper native build");
    assert!(compile.success(), "Whisper native build failed");
    println!("cargo:rustc-link-search=native={}", build.display());
    for archive in [
        "subsonic_whisper",
        "whisper",
        "ggml",
        "ggml-cpu",
        "ggml-base",
    ] {
        println!("cargo:rustc-link-lib=static={archive}");
    }
    println!("cargo:rustc-link-lib=dylib=c++_shared");
    println!("cargo:rustc-link-lib=dylib=dl");
    println!("cargo:rustc-link-lib=dylib=m");
}
