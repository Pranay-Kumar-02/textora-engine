#!/usr/bin/env bash
# Tests the app on a running emulator or phone with a real Textora. Build both APKs first, see android/README.md
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d); pictures=${1:-build/pictures}; port=8766; app=io.github.pranaykumar02.textora
mkdir -p "$pictures" "$work/media"

python -m textora_engine serve --port $port --output "$work/library" --media-dir "$work/media" > "$pictures/server.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true; adb logcat -d UiDevice:S '*:V' > "$pictures/logcat.txt" 2>/dev/null || true' EXIT
for _ in $(seq 60); do curl -sf http://127.0.0.1:$port/v1/health > /dev/null && break; sleep 1; done
key=$(python -m textora_engine keys create --name "Test phone" --output "$work/library" | grep -o 'tx_live_[0-9a-f]*$')
python test/library.py "$work" $port "$key"

# A slow emulator says that its own apps don't respond, and that would cover this one
adb shell settings put global hide_error_dialogs 1
adb push "$work/phone-video.mp4" /sdcard/Download/phone-video.mp4
# The window for choosing a file only shows what Android has registered, and a busy emulator takes its time
for _ in $(seq 30); do
  adb shell content call --uri content://media --method scan_file --arg /sdcard/Download/phone-video.mp4 > /dev/null || true
  adb shell content query --uri content://media/external/video/media --projection _display_name | grep -q phone-video && break
  sleep 2
done
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
# 10.0.2.2 is the computer, seen from an emulator
adb shell "am instrument -w -e link 'http://10.0.2.2:$port/app/#/key/$key' $app.test/androidx.test.runner.AndroidJUnitRunner" | tee "$pictures/result.txt"
adb pull "/sdcard/Android/data/$app/files/." "$pictures" || true
grep -q "^OK (" "$pictures/result.txt"
# The saved text is a file on the phone
adb shell "cat '/sdcard/Download/Packets and routers.txt'" | grep -q "cut into small packets"
# The upload arrived on the computer with the name it has on the phone
curl -sf -H "X-API-Key: $key" http://127.0.0.1:$port/v1/jobs | grep -q '"phone-video"'

# Without the computer, the app says what to do
kill $server
adb shell am force-stop $app
adb shell am start -W -n $app/app.textora.MainActivity
sleep 6
adb exec-out screencap -p > "$pictures/9-unreachable.png"
adb shell uiautomator dump /sdcard/window.xml > /dev/null
adb shell cat /sdcard/window.xml | grep -q "computer doesn"
echo "The app works"
