# Deploy mixtop on a headless Linux audio server

Target: Ubuntu/Debian with PipeWire, running as your user with lingering enabled.

```bash
sudo loginctl enable-linger "$USER"
mkdir -p ~/.config/pipewire/pipewire.conf.d
cp deploy/99-mixtop-48k.conf ~/.config/pipewire/pipewire.conf.d/
systemctl --user restart pipewire pipewire-pulse wireplumber

# virtual mix buses (MIX1/MIX2/FX1/FX2 + their .in inputs)
bash deploy/mixtop-buses.sh

# optional: ring recorder (2 h circular buffer, 5-min segments)
bash deploy/ring-rec.sh &          # or install as a systemd user service

# console TUI on tty1 at boot (optional)
mkdir -p ~/.config/systemd/user
cp deploy/mixtop-console.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mixtop-console.service
```

Then clone this repo on the server and run `npm ci && npm run build`, or use
`python3 mixtop.py` directly (no build needed).

## Files

- `99-mixtop-48k.conf` — forces the PipeWire graph to 48 kHz / quantum 1024.
- `mixtop-buses.sh` — starts 4 `pw-loopback` virtual buses.
- `ring-rec.sh` — circular recorder: one 5-min segment per source, keeps the last 24.
- `ring-save.sh` — dumps the ring to a single multichannel 24-bit WAV in `recordings/`.
- `mixtop-console.service` — runs the TUI on tty1 at login.
