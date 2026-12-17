# mixtop

Banana-style **headless mixer + recorder** over PipeWire, with a full-screen ANSI TUI.
Two interchangeable frontends, same core:

- **`src/` (TypeScript/Node, 0 runtime deps)** — full CLI + TUI + multitrack recorder + FX insert + preset reconciler.
- **`mixtop.py` (Python 3 stdlib, 0 deps)** — lightweight CLI (`status`, `ports`, `route`, `vol`, `mute`, `rec`, `tui`) that runs anywhere Python runs.

Both support a **remote mode**: set `MIXTOP_REMOTE_HOST=user@audio-server` and every
command is relayed over SSH to a headless Linux box running PipeWire — so you can drive
the mixer from PowerShell/cmd on Windows or any laptop.

## Requirements

- A Linux host with PipeWire (server side), or any machine with `pw-dump`/`pw-link`/`wpctl` (local side).
- Client side: Node.js ≥ 18 (TS build) **or** Python ≥ 3.10 (mixtop.py). SSH client for remote mode.

## Build & run (TypeScript)

```bash
npm ci
npm run build
node dist/index.js status        # local mode (on the PipeWire host)
node dist/index.js tui           # full-screen mixer
```

## Run (Python, no build)

```bash
python3 mixtop.py status
python3 mixtop.py tui
```

## Remote mode (from Windows PowerShell / macOS / another Linux box)

```powershell
$env:MIXTOP_REMOTE_HOST = "user@192.0.2.10"   # your audio server
.\mixtop.ps1 status
.\mixtop.ps1 tui                                # ssh -t, full-screen
```

```bash
export MIXTOP_REMOTE_HOST=user@192.0.2.10
python3 mixtop.py status
node dist/index.js tui
```

On the server, `MIXTOP_LOCAL=1` is set automatically to prevent relay loops.

## CLI commands

```
status                list PipeWire nodes (sinks/sources/streams)
ports [nodeId]        list ports
route <outP> <inP>    pw-link connect
unroute <outP> <inP>  pw-link disconnect
vol <node> <0..1>     wpctl set-volume
mute <node> <0|1>     wpctl set-mute
rec start|stop|status|punch-in|punch-out|loop [s]|list   multitrack recorder (recArm channels of the preset)
fx on [--filter F]|off|status   FX insert (ffmpeg aecho+volume) between FX bus and output
apply                 reconcile preset links into the live graph
tui                   full-screen mixer panel (meters, faders, routing)
preset list|load|save [name]
```

Global flags: `--preset/-p <name>`, `-r/--rec` (record straight away), `rec start --bits 16|24|32`.

## Deploy on a headless audio server

See [`deploy/`](deploy/README.md): PipeWire 48 kHz config, virtual mix buses
(`mixtop.MIX1/MIX2/FX1/FX2`), systemd units for the console TUI, and the 2 h
circular ring recorder (`ring-rec.sh` / `ring-save.sh`) that dumps the last 2 h
to a multichannel 24-bit WAV — the "pre-rec" that never misses the take.

## Presets

`presets/example.json` shows the v2 preset format (channels with `hwKey` =
`object.path` of the capture port, `recArm`, and `links` as `[out, in]` port pairs).
Copy it to `presets/default.json` on the server and fill in your own `hwKey`s
(from `mixtop ports`).

## License

MIT — see [LICENSE](LICENSE).

## Preview

- **Interactive demo (simulation):** [`docs/index.html`](docs/index.html) — open it in a browser, or via GitHub Pages when enabled. Strip selection, draggable faders, mute/rec-arm, animated (simulated) meters, and the equivalent CLI commands with a copy button. clearly labeled as a simulation.
- **Static mockup:** ![mixtop TUI mockup](docs/mockup.svg)

Both are **simulations/mockups** drawn with the app's real design tokens (`src/tui/theme.ts`); the real TUI requires a PipeWire host.
