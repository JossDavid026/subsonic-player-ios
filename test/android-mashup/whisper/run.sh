#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_SERIAL:?Select a dedicated Android emulator with ANDROID_SERIAL}"
if [[ $# != 3 && $# != 4 || "${4:-}" != "" && "${4:-}" != "--stems" ]]; then
    echo 'Usage: run.sh MOBILE_X86_64_SO TINY_Q5_1_MODEL SPEECH_AUDIO [--stems]' >&2
    exit 2
fi
sdk=${ANDROID_SDK_ROOT:-/opt/android-sdk}
ndk=${ANDROID_NDK_HOME:-"$sdk/ndk/27.1.12297006"}
adb="$sdk/platform-tools/adb"
here=$(cd "$(dirname "$0")" && pwd -P)
work=$(mktemp -d)
remote="/data/local/tmp/subsonic-whisper-jni-$(date +%s)-$$"
cleanup() {
    "$adb" shell rm -rf "$remote" >/dev/null
    rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/classes" "$work/dex"
platform="$sdk/platforms/android-35/android.jar"
javac --release 11 -cp "$platform" -d "$work/classes" "$here/WhisperCheck.java"
jar cf "$work/check.jar" -C "$work/classes" .
"$sdk/build-tools/36.0.0/d8" --lib "$platform" --min-api 24 --output "$work/dex" "$work/check.jar"
ffmpeg -nostdin -loglevel error -stream_loop -1 -i "$3" -t 36 -ar 44100 -ac 2 -c:a pcm_s16le "$work/voice.wav"
"$adb" shell mkdir -p "$remote"
"$adb" push "$work/dex/classes.dex" "$remote/classes.dex"
"$adb" push "$1" "$remote/libautomix_android.so"
"$adb" push "$2" "$remote/ggml-tiny-q5_1.bin"
"$adb" push "$work/voice.wav" "$remote/voice.wav"
"$adb" push "$ndk/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/x86_64-linux-android/libc++_shared.so" "$remote/"
"$adb" shell chmod 444 "$remote/classes.dex"
stems=
if [[ "${4:-}" == "--stems" ]]; then
    read -r hash _ < <(sha256sum "$work/voice.wav")
    stems="$remote/$hash"
    "$adb" shell mkdir -p "$stems"
    ffmpeg -nostdin -loglevel error -i "$work/voice.wav" -c:a flac "$work/flac-vocals.flac"
    printf '%s\n' '{"quality":"flac","frames":1587600}' > "$work/storage.json"
    "$adb" push "$work/storage.json" "$work/flac-vocals.flac" "$stems/"
fi
"$adb" shell "LD_LIBRARY_PATH=$remote CLASSPATH=$remote/classes.dex app_process /system/bin com.subsonic.player.mashup.WhisperCheck $remote/libautomix_android.so $remote/automix.sqlite3 $remote/voice.wav $remote/ggml-tiny-q5_1.bin $stems"
