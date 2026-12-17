#!/usr/bin/env bash
# mixtop-buses.sh — start the 4 virtual mix buses (MIX1/MIX2/FX1/FX2 + .in inputs)
set -u
for bus in MIX1 MIX2 FX1 FX2; do
  if ! pw-cli ls Node 2>/dev/null | grep -q "mixtop.$bus"; then
    pw-loopback --capture-props="audio.position=[FL FR]" --playback-props="audio.position=[FL FR] node.name=mixtop.$bus node.description=\"mixtop $bus\" &>/dev/null &
    pw-loopback --capture-props="audio.position=[FL FR]" --playback-props="audio.position=[FL FR] node.name=mixtop.$bus.in node.description=\"mixtop $bus input\" &>/dev/null &
  fi
done
sleep 1
pw-cli ls Node | grep mixtop || true
