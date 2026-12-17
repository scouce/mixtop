#!/usr/bin/env bash
# ring-rec.sh — circular "pre-rec" ring buffer: records every armed source in
# 5-minute segments and keeps only the last 24 segments (~2 h) per source.
# Usage: ring-rec.sh <nodeId> [nodeId...]   (run in background)
set -u
SEG_SECS=300
KEEP=24
DIR="${HOME}/mixtop/ring"
mkdir -p "$DIR"
for node in "$@"; do
  (
    while true; do
      f="$DIR/seg-${node}-$(date +%Y%m%d-%H%M%S).wav"
      pw-record --rate 48000 --target "$node" "$f" 2>/dev/null &
      pid=$!
      sleep "$SEG_SECS"
      kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
      ls -1t "$DIR"/seg-"$node"-*.wav 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
    done
  ) &
done
wait
