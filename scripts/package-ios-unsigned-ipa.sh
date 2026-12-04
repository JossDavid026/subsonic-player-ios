#!/bin/bash
set -euo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

if [[ $# -ne 2 || "$2" != *.ipa ]]; then
  fail "Uso: $0 <directorio Release-iphoneos> <destino.ipa>"
fi

app_name=SubsonicPlayer.app
app_path="$1/$app_name"
output="$2"
info_plist="$app_path/Info.plist"

[[ -d "$app_path" && -f "$info_plist" ]] || fail "No se encontró $app_path con Info.plist."

plist_value() {
  /usr/libexec/PlistBuddy -c "Print :$1" "$info_plist"
}

[[ "$(plist_value CFBundlePackageType)" == APPL ]] || fail "El bundle no es una aplicación."
[[ "$(plist_value CFBundleSupportedPlatforms:0)" == iPhoneOS ]] || fail "El bundle debe ser para iPhoneOS."
[[ "$(plist_value DTPlatformName)" == iphoneos ]] || fail "La plataforma del SDK debe ser iphoneos."

executable=$(plist_value CFBundleExecutable)
[[ -n "$executable" && "$executable" != */* ]] || fail "CFBundleExecutable no identifica un archivo del bundle."
[[ -f "$app_path/$executable" && -x "$app_path/$executable" ]] || fail "Falta el ejecutable del bundle."
[[ -f "$app_path/main.jsbundle" && -s "$app_path/main.jsbundle" ]] || fail "Falta el bundle JavaScript de Release."

onnx_runtime="$app_path/Frameworks/onnxruntime.framework/onnxruntime"
[[ -s "$onnx_runtime" ]] || fail "Falta ONNX Runtime para iPhoneOS."
[[ -s "$app_path/alarm_fallback.wav" ]] || fail "Falta el tono de alarma."
for model in scnet.int8.onnx beat_this_small.onnx mel_spectrogram.onnx ggml-tiny-q5_1.bin; do
  [[ -s "$app_path/SubsonicModels/$model" ]] || fail "Falta el modelo $model."
done

# El simulador también puede producir arm64. LC_BUILD_VERSION distingue iOS de iOS Simulator.
for binary in "$app_path/$executable" "$onnx_runtime"; do
  build_info=$(xcrun vtool -arch arm64 -show-build "$binary")
  if ! awk '$1 == "platform" && $2 == "IOS" { found = 1 } END { exit !found }' <<< "$build_info"; then
    fail "$binary debe estar enlazado para iOS de dispositivo en ARM64."
  fi
done
if [[ -e "$app_path/_CodeSignature" || -e "$app_path/embedded.mobileprovision" ]]; then
  fail "El bundle contiene una firma o un perfil incrustado."
fi

output_dir=$(dirname -- "$output")
mkdir -p -- "$output_dir"
staging_dir=$(mktemp -d "$output_dir/.subsonic-ipa.XXXXXX")
trap 'rm -rf -- "$staging_dir"' EXIT

mkdir "$staging_dir/Payload"
ditto "$app_path" "$staging_dir/Payload/$app_name"
archive="$staging_dir/SubsonicPlayer.ipa"
ditto -c -k --norsrc --keepParent "$staging_dir/Payload" "$archive"

unzip -tq "$archive"
unzip -Z -1 "$archive" | awk -v bundle="Payload/$app_name/" -v executable="$executable" '
  $0 == "Payload/" { next }
  index($0, bundle) != 1 { invalid = 1; next }
  $0 == bundle "Info.plist" { plist++ }
  $0 == bundle executable { binary++ }
  $0 == bundle "main.jsbundle" { javascript++ }
  END { exit (invalid || plist != 1 || binary != 1 || javascript != 1) }
' || fail "Se esperaba un único Payload/$app_name con Info.plist, ejecutable y main.jsbundle."

mv -f -- "$archive" "$output"
printf 'IPA verificado: %s\n' "$output"
