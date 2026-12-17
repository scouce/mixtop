#!/usr/bin/env bash
# ring-save.sh — dump the ring buffer to one multichannel 24-bit WAV.
# Per-source segments are concatenated per channel, then amerge'd.
set -u
DIR="${HOME}/mixtop/ring"
TMP="${HOME}/mixtop/ring/concat"
OUT="${HOME}/mixtop/recordings/ring-$(date +%Y%m%d-%H%M).wav"
mkdir -p "$TMP" "${HOME}/mixtop/recordings"
rm -f "$TMP"/part-*.wav

declare -A seen
inputs=()
for seg in $(ls -1t "$DIR"/seg-*.wav 2>/dev/null); do
  base=$(basename "$seg" .wav)           # seg-<node>-<ts>
  node=${base#seg-}; node=${node%%-*}
  if [ -z "${seen[$node]:-}" ]; then
    seen[$node]=1
    chs=$(ffprobe -v error -show_entries stream=channels -of csv=p=0 "$seg")
    for ((c = 0; c < chs; c++)); do
      inputs+=("$TMP/part-$node-$c.wav")
    done
  fi
done

# concat per node+channel (oldest first), then pan to mono parts
for node in "${!seen[@]}"; do
  segs=$(ls -1 "$DIR"/seg-"$node"-*.wav 2>/dev/null | sort)
  n=0
  for seg in $segs; do
    chs=$(ffprobe -v error -show_entries stream=channels -of csv=p=0 "$seg")
    for ((c = 0; c < chs; c++)); do
      ffmpeg -y -i "$seg" -af "pan=mono|c0=c$c" "$TMP/part-$node-$c.wav" -loglevel error 2>/dev/null || true
      n=$((n + 1))
    done
  done
done

mapfile -t parts < <(ls -1 "$TMP"/part-*.wav 2>/dev/null | sort -t- -k2,2n -k3,3n)
if [ ${#parts[@]} -eq 0 ]; then echo "ring vacío"; exit 1; fi
args=(); for p in "${parts[@]}"; do args+=(-i "$p"); done
n=${#parts[@]}
ffmpeg -y "${args[@]}" -filter_complex "amerge=inputs=$n[a]" -map "[a]" -c:a pcm_s24le "$OUT"
echo "volcado: $OUT"
ffprobe -v error -show_entries format=duration -show_entries stream=channels,sample_rate -of csv "$OUT"
