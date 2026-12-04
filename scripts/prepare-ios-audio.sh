#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
destination="$repo/ios/build/SubsonicAudio"
if [[ "$(uname -s)" != Darwin ]]; then
    echo "La preparación nativa requiere macOS y el SDK de iPhoneOS." >&2
    exit 1
fi

export PATH="$HOME/.cargo/bin:$PATH"
mkdir -p "$destination"
scratch="$(mktemp -d "$destination/.prepare.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

download_checked() {
    local url="$1" digest="$2" file="$3"
    curl --fail --location --retry 3 --silent --show-error "$url" -o "$file"
    printf '%s  %s\n' "$digest" "$file" | shasum -a 256 -c -
}

ort_version=1.23.2
ort_archive="onnxruntime-ios-xcframework-$ort_version.zip"
download_checked "https://github.com/VOICEVOX/onnxruntime-builder/releases/download/onnxruntime-$ort_version/$ort_archive" \
    3f18658ca2fbff7fecd7f20c6a52ae7dc5b4c2c8dda7772a446b1c9064dc2dd1 "$scratch/$ort_archive"
unzip -q "$scratch/$ort_archive" -d "$scratch"
ort_framework="$scratch/onnxruntime.xcframework/ios-arm64/onnxruntime.framework"
test -f "$ort_framework/onnxruntime"

whisper_model=ggml-tiny-q5_1.bin
download_checked "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/$whisper_model" \
    818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7 "$scratch/$whisper_model"

export IPHONEOS_DEPLOYMENT_TARGET=16.0
export SDKROOT
SDKROOT="$(xcrun --sdk iphoneos --show-sdk-path)"
cmake -S "$repo/rust/automix-android/whisper" -B "$scratch/whisper" \
    -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$SDKROOT" -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$IPHONEOS_DEPLOYMENT_TARGET" -DCMAKE_BUILD_TYPE=Release \
    -DWHISPER_COREML=OFF -DGGML_CPU_KLEIDIAI=OFF -DGGML_BUILD_TESTS=OFF -DGGML_BUILD_EXAMPLES=OFF
cmake --build "$scratch/whisper" --target subsonic_whisper --config Release --parallel 3

rustup target add --toolchain 1.96.0 aarch64-apple-ios
cargo +1.96.0 build --manifest-path "$repo/rust/Cargo.toml" --package automix-ios \
    --locked --release --target aarch64-apple-ios --target-dir "$destination/cargo"
whisper_archives=()
for library in subsonic_whisper whisper ggml ggml-base ggml-cpu; do
    archive="$(find "$scratch/whisper" -type f -name "lib$library.a" -print)"
    test -f "$archive"
    whisper_archives+=("$archive")
done
xcrun --sdk iphoneos libtool -static -o "$scratch/libSubsonicAudio.a" \
    "$destination/cargo/aarch64-apple-ios/release/libautomix_ios.a" "${whisper_archives[@]}"

mkdir -p "$destination/models" "$destination/frameworks"
cp "$repo/rust/models/"{beat_this_small,mel_spectrogram}.onnx "$destination/models/"
cp "$repo/rust/models/stems/scnet.int8.onnx" "$destination/models/"
cp "$repo/rust/models/stems/"{ONNX-Runtime-LICENSE,ONNX-Runtime-ThirdPartyNotices,SCNet-LICENSE,Audiojs-LICENSE}.txt "$destination/models/"
cp "$repo/rust/models/Beat-This-LICENSE" "$destination/models/"
mkdir -p "$destination/models/HRTF"
cp "$repo/rust/models/hrtf/"*.txt "$destination/models/HRTF/"
cp "$repo/rust/automix-android/whisper/vendor/LICENSE" "$destination/models/WHISPER-LICENSE"
mv "$scratch/$whisper_model" "$destination/models/"
ditto "$ort_framework" "$destination/frameworks/onnxruntime.framework"
mv "$scratch/libSubsonicAudio.a" "$destination/libSubsonicAudio.a"
