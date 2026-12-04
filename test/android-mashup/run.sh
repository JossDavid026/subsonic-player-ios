#!/usr/bin/env bash
# Run on a dedicated Android emulator with the existing Subsonic app and prepared local fixtures.
set -euo pipefail
: "${ANDROID_SERIAL:?Select a dedicated emulator with ANDROID_SERIAL}"
radio=false
if [[ $# == 3 && $1 == --radio ]]; then radio=true; shift; fi
if [[ $radio == false && $# != 6 ]]; then
  echo 'Usage: run.sh MOBILE_X86_64_SO DEVICE_ORIGINAL DEVICE_STEM_CACHE DEVICE_120BPM DEVICE_TONE DEVICE_MODELS' >&2
  exit 2
fi
lib=$1
shift
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
work=$(mktemp -d)
remote="/data/local/tmp/mashup-check-$(date +%s)-$$"
cleanup() {
  adb shell rm -rf "$remote" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
sdk=${ANDROID_SDK_ROOT:-/opt/android-sdk}
compiled="$repo/android/app/build/tmp/kotlin-classes/debug"
platform="$sdk/platforms/android-35/android.jar"
mkdir -p "$work/classes" "$work/dex"
javac --release 11 -cp "$compiled:$platform" -d "$work/classes" "$repo"/test/android-mashup/*.java
cp "$compiled"/com/subsonic/player/mashup/{MashupModule*,MashupPreview*,MashupFiles,MashupNative*,WavPreview*,Whisper*,MashupResources*}.class "$work/classes/com/subsonic/player/mashup/"
stems=com/subsonic/player/stems
adapters=com/doublesymmetry/trackplayer/automix
player="$repo/node_modules/react-native-track-player/android/build/tmp/kotlin-classes/debug"
mkdir -p "$work/classes/$stems" "$work/classes/$adapters"
cp "$compiled/$stems"/{StemLibrary*,StemNative*,StemEntry*,StemAudio*,PreparationService*,PreparationKind,PreparationProgress,OptionalPreparation}.class "$work/classes/$stems/"
cp "$player/$adapters"/{AutoMixLibrary*,RustAutoMix*,StemPlaybackGate*}.class "$work/classes/$adapters/"
(cd "$work/classes" && jar cf "$work/check.jar" .)
"$sdk/build-tools/36.0.0/d8" --lib "$platform" --min-api 24 --output "$work/dex" "$work/check.jar"
adb shell mkdir -p "$remote"
adb push "$work/dex/classes.dex" "$lib" "$sdk/ndk/27.1.12297006/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/x86_64-linux-android/libc++_shared.so" "$remote/"
if [[ $radio == true ]]; then
  adb push "$1/eight-bars.wav" "$remote/song.wav"
  adb push "$1/analysis.sqlite3" "$remote/automix.sqlite3"
  app=$(adb shell pm path com.subsonic.player | tr -d '\r' | sed -n '1s/^package://p')
  [[ "$app" =~ ^/[a-zA-Z0-9./_+=~-]+$ ]]
  adb shell chmod 444 "$remote/classes.dex"
  adb shell "LD_LIBRARY_PATH=$remote CLASSPATH=$remote/classes.dex:$app app_process /system/bin com.subsonic.player.mashup.RadioProfileCheck $remote"
  exit
fi
# Only fixed test fixture paths without shell metacharacters may be passed through adb shell.
for path in "$@"; do [[ "$path" =~ ^/[a-zA-Z0-9./_-]+$ ]] || exit 2; done
if [[ -n "${MASHUP_PENDING_FIXTURE:-}" ]]; then
  adb push "$MASHUP_PENDING_FIXTURE/eight-bars.wav" "$MASHUP_PENDING_FIXTURE/analysis.sqlite3" "$remote/"
fi
app=$(adb shell pm path com.subsonic.player | tr -d '\r' | sed -n '1s/^package://p')
[[ "$app" =~ ^/[a-zA-Z0-9./_+=~-]+$ ]]
adb shell chmod 444 "$remote/classes.dex"
adb shell "LD_LIBRARY_PATH=$remote CLASSPATH=$remote/classes.dex:$app app_process /system/bin com.subsonic.player.mashup.MashupDeviceCheck $remote $* preview"

# Optional: render the host bank's winning musical arrangement with fresh on-device SCNet stems.
if [[ -n "${MASHUP_PROFESSIONAL_FIXTURES:-}" ]]; then
  : "${MASHUP_DEVICE_SCNET_MODEL:?Set the absolute path of the model on the emulator}"
  : "${MASHUP_DEVICE_RUNTIME:?Set the path of the Android ONNX Runtime library on the emulator}"
  for path in "$MASHUP_DEVICE_SCNET_MODEL" "$MASHUP_DEVICE_RUNTIME"; do
    [[ "$path" =~ ^/[a-zA-Z0-9./_-]+$ ]] || exit 2
  done
  samples=$(realpath "$MASHUP_PROFESSIONAL_FIXTURES")
  measure="$repo/rust/target/x86_64-linux-android/release/examples/measure"
  [[ -x "$measure" && -f "$samples/render-plan.json" ]]
  results=$(mktemp -d "$repo/rust/target/mashup-validation/android-professional-XXXXXX")
  adb push "$measure" "$samples/pulso.wav" "$samples/sincopa.wav" "$samples/melodia.wav" "$remote/"
  for track in pulso sincopa melodia; do
    adb shell "cd $remote && LD_LIBRARY_PATH=$remote ORT_DYLIB_PATH=$MASHUP_DEVICE_RUNTIME ./measure $MASHUP_DEVICE_SCNET_MODEL $track.wav cache-$track 2" > "$results/$track-separation.log" 2>&1
  done
  python3 - "$samples/render-plan.json" "$remote" "$results/render-plan.json" <<'PY'
import json
from pathlib import Path
import sys

plan = json.loads(Path(sys.argv[1]).read_text())
for clip in plan['clips']:
    song = clip['trackId']
    assert song in ('pulso', 'sincopa', 'melodia')
    clip['sourcePath'] = f'{sys.argv[2]}/{song}.wav'
    clip['stemDirectory'] = f"{sys.argv[2]}/cache-{song}/{clip['fingerprint']}"
Path(sys.argv[3]).write_text(json.dumps(plan, indent=2))
PY
  adb push "$results/render-plan.json" "$remote/"
  adb shell "LD_LIBRARY_PATH=$remote CLASSPATH=$remote/classes.dex:$app app_process /system/bin com.subsonic.player.mashup.MashupPlanCheck $remote" > "$results/render.log"
  adb pull "$remote/professional.wav" "$results/professional.wav"
  python3 "$repo/test/mashup-audio/verify.py" "$results" > "$results/verification.json"
  cat "$results/verification.json"
  echo "WAV y mediciones guardados en $results"
fi
