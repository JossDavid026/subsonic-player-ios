#!/usr/bin/env bash
# Reuses the compiled mobile classes, the model and local voice fixtures. Generates a DEX only.
set -euo pipefail
: "${ANDROID_SERIAL:?Select a dedicated x86_64 Android emulator}"
: "${WHISPER_TEST_KOTLIN_STDLIB:?Set the path to kotlin-stdlib.jar from the Android build}"
if [[ $# != 3 ]]; then
    echo 'Usage: run-preparation.sh MOBILE_X86_64_SO TINY_Q5_1_MODEL SPEECH_AUDIO' >&2
    exit 2
fi
sdk=${ANDROID_SDK_ROOT:-/opt/android-sdk}
ndk=${ANDROID_NDK_HOME:-"$sdk/ndk/27.1.12297006"}
adb="$sdk/platform-tools/adb"
here=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$here/../../.." && pwd -P)
classes="$repo/android/app/build/tmp/kotlin-classes/debug"
trackplayer="$repo/node_modules/react-native-track-player/android/build/tmp/kotlin-classes/debug"
platform="$sdk/platforms/android-35/android.jar"
work=$(mktemp -d)
remote="/data/local/tmp/subsonic-whisper-preparation-$$"
cleanup() {
    "$adb" shell rm -rf "$remote" >/dev/null
    rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/classes/com/subsonic/player/"{mashup,stems} "$work/classes/com/doublesymmetry/trackplayer/automix" "$work/dex"
cp "$classes"/com/subsonic/player/mashup/{Whisper*,MashupResources*}.class "$work/classes/com/subsonic/player/mashup/"
cp "$classes"/com/subsonic/player/stems/*.class "$work/classes/com/subsonic/player/stems/"
cp "$trackplayer"/com/doublesymmetry/trackplayer/automix/{RustAutoMix*,StemPlaybackGate*,AutoMixLibrary*}.class "$work/classes/com/doublesymmetry/trackplayer/automix/"
javac --release 11 -cp "$platform:$work/classes:$WHISPER_TEST_KOTLIN_STDLIB" -d "$work/classes" "$here/WhisperPreparationCheck.java"
jar cf "$work/check.jar" -C "$work/classes" .
"$sdk/build-tools/36.0.0/d8" --lib "$platform" --min-api 24 --output "$work/dex" "$work/check.jar" "$WHISPER_TEST_KOTLIN_STDLIB"
ffmpeg -nostdin -loglevel error -stream_loop -1 -i "$3" -t 36 -ar 44100 -ac 2 -c:a pcm_s16le "$work/voice.wav"
"$adb" shell mkdir -p "$remote/whisper"
"$adb" push "$work/dex/classes.dex" "$remote/classes.dex"
"$adb" push "$1" "$remote/libautomix_android.so"
"$adb" push "$2" "$remote/whisper/ggml-tiny-q5_1.bin"
"$adb" push "$work/voice.wav" "$remote/voice.wav"
"$adb" push "$ndk/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/x86_64-linux-android/libc++_shared.so" "$remote/"
"$adb" shell chmod 444 "$remote/classes.dex"
"$adb" shell "LD_LIBRARY_PATH=$remote CLASSPATH=$remote/classes.dex app_process /system/bin com.subsonic.player.mashup.WhisperPreparationCheck $remote"
