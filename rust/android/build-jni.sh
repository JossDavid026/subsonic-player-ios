#!/usr/bin/env bash
set -euo pipefail

if (( $# < 3 )); then
    echo 'Uso: build-jni.sh NDK SALIDA ABI [ABI...]' >&2
    exit 2
fi

ndk=$(cd "$1" && pwd -P)
mkdir -p "$2"
destination=$(cd "$2" && pwd -P)
shift 2
cd "$(dirname "$0")/.."
case "$(uname -s)" in
    Linux) host=linux-x86_64 ;;
    Darwin) host=darwin-x86_64 ;;
    *) echo 'AutoMix requiere el NDK en Linux o macOS.' >&2; exit 2 ;;
esac
toolchain="$ndk/toolchains/llvm/prebuilt/$host/bin"
api=24
target_dir=${CARGO_TARGET_DIR:-target}
for abi in "$@"; do
    case "$abi" in
        arm64-v8a) target=aarch64-linux-android; compiler=$target ;;
        armeabi-v7a) target=armv7-linux-androideabi; compiler=armv7a-linux-androideabi ;;
        x86) target=i686-linux-android; compiler=$target ;;
        x86_64) target=x86_64-linux-android; compiler=$target ;;
        *) echo "ABI no reconocida: $abi" >&2; exit 2 ;;
    esac
    cargo_features=()
    rust_flags='-C link-arg=-Wl,-z,defs'
    if [[ ${SUBSONIC_AUTOMIX_STREAMING_ONLY:-0} == 1 ]]; then
        cargo_features+=(--no-default-features)
    fi
    if [[ ${SUBSONIC_AUTOMIX_MASHUP:-0} == 1 ]]; then
        cargo_features+=(--features mashup)
        if [[ "$abi" == arm64-v8a || "$abi" == x86_64 ]]; then
            cargo_features+=(--features whisper)
            rust_flags+=' -C link-arg=-Wl,-z,max-page-size=16384'
        fi
    fi
    target_env=${target//-/_}
    target_upper=$(printf '%s' "$target_env" | tr '[:lower:]' '[:upper:]')
    linker_env=CARGO_TARGET_${target_upper}_LINKER
    env "$linker_env=$toolchain/$compiler$api-clang" \
        "CC_$target_env=$toolchain/$compiler$api-clang" \
        "CXX_$target_env=$toolchain/$compiler$api-clang++" \
        "AR_$target_env=$toolchain/llvm-ar" \
        "BINDGEN_EXTRA_CLANG_ARGS_$target_env=--sysroot=$toolchain/../sysroot --target=$compiler$api" \
        "CARGO_TARGET_${target_upper}_RUSTFLAGS=$rust_flags" \
        "ANDROID_NDK_HOME=$ndk" ANDROID_PLATFORM=android-24 CXXSTDLIB=c++_shared \
        cargo +stable build --locked --release --target "$target" --target-dir "$target_dir" \
            -p automix-android "${cargo_features[@]}"
    mkdir -p "$destination/$abi"
    "$toolchain/llvm-strip" --strip-unneeded -o "$destination/$abi/libautomix_android.so" \
        "$target_dir/$target/release/libautomix_android.so"
done
