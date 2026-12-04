#!/usr/bin/env bash
set -euo pipefail

prepared="$SRCROOT/build/SubsonicAudio"
test -f "$prepared/libSubsonicAudio.a"
test -f "$prepared/models/scnet.int8.onnx"
test -f "$prepared/models/ggml-tiny-q5_1.bin"
test -f "$prepared/frameworks/onnxruntime.framework/onnxruntime"

ditto "$prepared/models" "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/SubsonicModels"
cp "$SRCROOT/../android/app/src/main/res/raw/alarm_fallback.wav" "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/"
mkdir -p "$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH"
ditto "$prepared/frameworks/onnxruntime.framework" "$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH/onnxruntime.framework"
