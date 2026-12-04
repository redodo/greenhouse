#!/usr/bin/env bash
# Reproduce vendor/freesound-shutter/shutter.mp3, the recording the "Shutter"
# sound plays (SAMPLES in src/renderer/src/sounds.ts): "Camera shutter.mp3" by
# areniporgen, https://freesound.org/s/693545/, released under CC0 1.0.
#
# Freesound serves the original only to a logged-in account, so this takes the
# public high-quality preview, trims its leading silence, mixes it to mono, sets
# its peak to -3 dB and then applies the tuning below, so the app plays the
# file as it is. The tuning was picked by ear in a tuner that played the clip
# through the same filters at the app's master gain.
#
# Usage: scripts/update-shutter-sound.sh        (needs curl and ffmpeg)
set -euo pipefail
cd "$(dirname "$0")/.."

URL='https://cdn.freesound.org/previews/693/693545_15072041-hq.mp3'
# A two-pole high-pass (Butterworth, ffmpeg's default for `highpass`): takes
# out the body of the click so it reads as a small shutter.
HIGHPASS_HZ=1324
# Below the -3 dB peak, so it sits under the app's other sounds.
VOLUME_DB=-14
# 192 kbps rather than less: the filtered, quieter signal kept 0.98 of its
# shape (correlation with the lossless filter output) at 96 kbps and 0.9996 here,
# for under 9 KB.
OUT=vendor/freesound-shutter/shutter.mp3
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

curl -fsSL "$URL" -o "$TMP/preview.mp3"
peak=$(ffmpeg -hide_banner -i "$TMP/preview.mp3" -af volumedetect -f null - 2>&1 |
  sed -n 's/.*max_volume: \([-0-9.]*\) dB.*/\1/p')
gain=$(awk -v p="$peak" 'BEGIN { printf "%.2f", -3 - p }')
mkdir -p "$(dirname "$OUT")"
ffmpeg -loglevel error -y -i "$TMP/preview.mp3" \
  -af "silenceremove=start_periods=1:start_threshold=-50dB,volume=${gain}dB,highpass=f=${HIGHPASS_HZ},volume=${VOLUME_DB}dB" \
  -ac 1 -ar 44100 -b:a 192k "$OUT"
echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
