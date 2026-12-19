#!/bin/sh
# How fast is Kokoro on an Android device? Times the natural voice's engine (sherpa-onnx) for the first sound of "Yes?" and of
# the first chunk of a 20-word sentence, outside the app: an emulator older than Android 8 (the app's minSdk) can run this, the
# app cannot be installed on it. Nothing here ships.
#
#   android/tools/tts-measure/run.sh <adb serial> <unpacked model folder> <model file> [threads]
#
# Example (the int8 model has model.int8.onnx, the fp32 one model.onnx; the folder holds voices.bin, tokens.txt, espeak-ng-data,
# lexicon-us-en.txt, lexicon-zh.txt): android/tools/tts-measure/run.sh emulator-5556 ~/models/kokoro-multi-lang-v1_0 model.onnx 3
# The numbers are the first sound of each text in milliseconds, six runs each; keep both models on the device one at a time
# (they are 160 and 360 MB).
set -e
SERIAL="$1"; DIR="$2"; FILE="$3"; THREADS="${4:-3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$SDK/platform-tools/adb -s $SERIAL"
BT="$(ls -d "$SDK"/build-tools/* | tail -1)"
PLATFORM="$(ls -d "$SDK"/platforms/android-* | tail -1)/android.jar"
AAR="$(ls "$HERE"/../../app/libs/sherpa-onnx-*.aar | head -1)"
KOTLIN="$(find "$HOME/.gradle" -name 'kotlin-stdlib-2*.jar' -not -name '*sources*' | tail -1)"
WORK="$(mktemp -d)"
unzip -oq "$AAR" classes.jar 'jni/arm64-v8a/*' -d "$WORK"
javac -cp "$WORK/classes.jar:$KOTLIN:$PLATFORM" -d "$WORK/out" "$HERE/Measure.java"
"$BT/d8" --min-api 21 --output "$WORK" "$WORK"/out/*.class "$WORK/classes.jar" "$KOTLIN" --lib "$PLATFORM" 2>/dev/null
$ADB shell mkdir -p /data/local/tmp/lib /data/local/tmp/kokoro
$ADB push "$WORK/classes.dex" /data/local/tmp/measure.dex >/dev/null 2>&1 2>&1
$ADB push "$WORK/jni/arm64-v8a/libsherpa-onnx-jni.so" /data/local/tmp/lib/ >/dev/null 2>&1
NAME="$(basename "$DIR")"
# (an old adb shell does not give back the exit status, so look at what ls says)
$ADB shell "ls /data/local/tmp/kokoro/$NAME/voices.bin 2>/dev/null" | grep -q voices.bin || $ADB push "$DIR" "/data/local/tmp/kokoro/$NAME" >/dev/null
$ADB shell "cd /data/local/tmp && LD_LIBRARY_PATH=/data/local/tmp/lib CLASSPATH=/data/local/tmp/measure.dex app_process /system/bin Measure /data/local/tmp/kokoro/$NAME $FILE $THREADS 3 'Yes?' 'Your meeting with Priya is at three thirty' 'this afternoon, and I have already set a reminder for you now.'" 2>&1 | grep -E 'LOAD|GEN' || true
rm -rf "$WORK"
