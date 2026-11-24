#!/usr/bin/env bash
set -euo pipefail

if (( $# < 5 || $# > 6 )); then
    echo 'Uso: measure-stems.sh SERIAL NDK ONNXRUNTIME-ANDROID.aar AUDIO DIRECTORIO-DE-RESULTADOS [PASADAS]' >&2
    exit 2
fi
adb_device=(adb -s "$1")
ndk=$(cd "$2" && pwd -P)
aar=$(realpath "$3")
fixture=$(realpath "$4")
passes=${6:-3}
[[ $passes =~ ^[1-9][0-9]*$ ]]
format=${fixture##*.}
[[ $format =~ ^[A-Za-z0-9]+$ ]]
mkdir -p "$5"
results=$(cd "$5" && pwd -P)
workspace=$(cd "$(dirname "$0")/.." && pwd -P)

abi=$("${adb_device[@]}" shell getprop ro.product.cpu.abi | tr -d '\r')
sdk=$("${adb_device[@]}" shell getprop ro.build.version.sdk | tr -d '\r')
processors=$("${adb_device[@]}" shell nproc | tr -d '\r')
[[ $sdk =~ ^[0-9]+$ && $processors =~ ^[1-9][0-9]*$ ]]
baseline_threads=$(( processors < 2 ? processors : 2 ))
case "$abi" in
    arm64-v8a) target=aarch64-linux-android ;;
    x86_64) target=x86_64-linux-android ;;
    *) echo "El banco de stems requiere un Android de 64 bits: $abi" >&2; exit 2 ;;
esac
case "$(uname -s)" in
    Linux) host=linux-x86_64 ;;
    Darwin) host=darwin-x86_64 ;;
    *) echo 'Se requiere el NDK en Linux o macOS.' >&2; exit 2 ;;
esac
toolchain="$ndk/toolchains/llvm/prebuilt/$host"
target_env=${target//-/_}
target_upper=$(printf '%s' "$target_env" | tr '[:lower:]' '[:upper:]')
compiler="$toolchain/bin/${target}24"
env "CARGO_TARGET_${target_upper}_LINKER=$compiler-clang" \
    "CC_${target_env}=$compiler-clang" \
    "CXX_${target_env}=$compiler-clang++" \
    "AR_${target_env}=$toolchain/bin/llvm-ar" \
    "BINDGEN_EXTRA_CLANG_ARGS_${target_env}=--sysroot=$toolchain/sysroot --target=${target}24" \
    "ANDROID_NDK_HOME=$ndk" ANDROID_PLATFORM=android-24 CXXSTDLIB=c++_shared \
    cargo +stable build --manifest-path "$workspace/Cargo.toml" --locked --release \
        --target-dir "$workspace/target" --target "$target" -p automix-stems --features benchmark --example measure

scratch=$(mktemp -d)
remote=$("${adb_device[@]}" shell 'mktemp -d /data/local/tmp/subsonic-stems.XXXXXX' | tr -d '\r')
[[ $remote =~ ^/data/local/tmp/subsonic-stems\.[A-Za-z0-9]+$ ]]
trap '"${adb_device[@]}" shell "rm -rf $remote" >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT
unzip -p "$aar" "jni/$abi/libonnxruntime.so" > "$scratch/libonnxruntime.so"
"${adb_device[@]}" push "$workspace/target/$target/release/examples/measure" "$remote/measure"
"${adb_device[@]}" push "$workspace/models/stems/scnet.int8.onnx" "$remote/model.onnx"
"${adb_device[@]}" push "$scratch/libonnxruntime.so" "$remote/libonnxruntime.so"
"${adb_device[@]}" push "$toolchain/sysroot/usr/lib/$target/libc++_shared.so" "$remote/libc++_shared.so"
"${adb_device[@]}" push "$fixture" "$remote/audio.$format"
"${adb_device[@]}" shell "chmod 755 $remote/measure"

"${adb_device[@]}" shell 'getprop ro.build.fingerprint; getprop ro.product.cpu.abi; getprop ro.soc.model; nproc; head -n 3 /proc/meminfo; settings get global airplane_mode_on; settings get global wifi_on; settings get global mobile_data' > "$results/device.txt"
sha256sum "$fixture" "$workspace/models/stems/scnet.int8.onnx" "$scratch/libonnxruntime.so" > "$results/inputs.sha256"

sample_temperature() {
    while true; do
        "${adb_device[@]}" shell 'date; dumpsys battery | sed -n "/temperature:/p"; dumpsys thermalservice' || true
        sleep 5
    done
}

measure() {
    local label=$1 threads=$2 provider=$3 profile=${4:-} status=0 sampler
    sample_temperature > "$results/thermal-$label.log" &
    sampler=$!
    printf 'provider=%s threads=%s\n' "$provider" "$threads" | tee "$results/$label.log"
    "${adb_device[@]}" shell "cd $remote && LD_LIBRARY_PATH=. ORT_DYLIB_PATH=./libonnxruntime.so ./measure model.onnx audio.$format $label $threads $provider $profile" \
        2>&1 | tee -a "$results/$label.log" || status=$?
    kill "$sampler" 2>/dev/null || true
    wait "$sampler" 2>/dev/null || true
    printf 'exit=%s\n' "$status" | tee -a "$results/$label.log"
    if (( status == 0 )) && [[ -n $profile ]]; then
        "${adb_device[@]}" shell "cat $remote/${profile}_*.json" > "$results/$profile.json" || status=$?
        "${adb_device[@]}" shell "cd $remote/$label && sha256sum */chunk-*.f32" > "$results/$profile-stems.sha256" || status=$?
    fi
    "${adb_device[@]}" shell "rm -rf $remote/$label"
    return "$status"
}

failure=0
for (( pass = 1; pass <= passes; pass++ )); do
    if (( pass % 2 == 1 )); then
        measure "before-$pass" "$baseline_threads" xnnpack || failure=1
        measure "after-$pass" "$processors" xnnpack || failure=1
    else
        measure "after-$pass" "$processors" xnnpack || failure=1
        measure "before-$pass" "$baseline_threads" xnnpack || failure=1
    fi
    if (( sdk >= 29 )); then
        measure "nnapi-$pass" "$processors" nnapi || failure=1
    fi
done
measure before-profile "$baseline_threads" xnnpack profile-before || failure=1
measure after-profile "$processors" xnnpack profile-after || failure=1
if (( sdk >= 29 )); then
    measure nnapi-profile "$processors" nnapi profile-nnapi || failure=1
else
    echo 'NNAPI sin CPU de referencia requiere Android 10 o posterior.' | tee "$results/nnapi-not-tested.log"
fi
exit "$failure"
