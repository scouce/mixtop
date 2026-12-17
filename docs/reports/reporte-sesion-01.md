# mixtop — Reporte de sesión 01 (2026-11-19)

Servidor: `usuario@servidor-audio.local` (Ubuntu 24.04.5, headless, sin pantalla/teclado).
Objetivo: mixer/CLI DAW estilo VoiceMeeter, 100% headless, de boot a apagado, controlable por SSH.

## 1. Visión y decisiones de alto nivel
- Monolito headless primero: sin entorno gráfico. FFmpeg como backbone DSP offline; PipeWire como grafo en tiempo real.
- Lenguaje del CLI: abierto (TS con referencia webDAW / C++ por ecosistema Ardour-Tracktion-JUCE / Rust). Pendiente de cerrar; prototipo se inclina a TS.
- Linger sí (boot→apagado sin login físico); unidad systemd con usuario dedicado descartada por ahora.
- Inspiración de ruteo: VoiceMeeter (strips→buses→matriz). Referencias open source activas: Ecasound, Liquidsoap, PipeWire, LV2, lsp-plugins, Carla.

## 2. Hardware detectado en el servidor
| Card | Dispositivo | Uso previsto |
|---|---|---|
| 0 | HDA Intel PCH (ALC892): `Analog` + `Alt Analog` (2 ADC estéreo = 4 mono) | In 3–4 (line) y Aux 5–6 |
| 1 | HDMI (SAMSUNG) | — |
| 2 | NVidia HDMI | — |
| 3 | ZOOM R12 (USB, modo Audio Interface 2in2out) | In 1–2 / Out 1–2 (Genelec en phones) |
| USB | Yamaha Digital Piano (MIDI) | cliente ALSA seq 32 |
| (futuro) | Zoom F1 | ins adicionales (diseño dinámico) |

## 3. Comandos ejecutados en el servidor (todos aceptados por el usuario)
1. `apt install -y pipewire pipewire-bin pipewire-jack pipewire-alsa wireplumber ffmpeg jackd2` — OK. Verificado: pw-top, pw-cli, pw-dump, pw-link, pw-dot, ffmpeg, jackd.
2. `sudo loginctl enable-linger usuario` — OK (`Linger=yes`).
3. `systemctl --user enable --now pipewire wireplumber pipewire-pulse` — OK (activos).
4. `systemctl --user restart wireplumber` — OK; detectó la R12 tras re-enumerar en modo audio (antes card4 sin PCM; ahora card3 con `USB Audio`).
5. `sudo pkill -f "dsh-superagen[t]"` — proceso `superagent` (node/dsh de otro usuario) detenido a petición del usuario; no afectaba al audio (1% CPU, VIRT alto pero RSS ~350MB).
6. Realtime: `rtkit` ya instalado; `groupadd -f audio`; `usermod -aG audio usuario`; creado `/etc/security/limits.d/99-usuario-audio.conf` con `@audio - rtprio 95` / `memlock unlimited`; restart de pipewire/wireplumber.

## 4. Estado del grafo (wpctl status, verificado)
- Devices: Built-in Audio (placa), ZOOM R12, HDMI NVidia.
- Sources: `ZOOM R12 Analog Stereo` (default, vol 1.00), `Built-in Audio Analog Stereo` (vol 1.00).
- Sinks: `ZOOM R12 Analog Stereo` (default, vol 0.40), IEC958, HDMI.
- Puertos clave: R12 in FL/FR = puertos 60/61 (nodo 40); R12 out FL/FR = 38/36 (nodo 41); PCH in FL/FR = 66/67 (nodo 43).
- MIDI: `32: Digital Piano` puenteado a PipeWire (cliente `PipeWire-System`, nodo Midi-Bridge); enlaçable con pw-link/aconnect.

## 5. Pendiente técnico: RT real
- Tras el paso 6, los hilos de audio (`module-rt`, `pw-data-loop`) siguen en SCHED_OTHER porque el gestor de usuario arrancó en boot antes de entrar en el grupo audio.
- **Pendiente (propuesto, no ejecutado):** `sudo systemctl restart user@1000` para que PAM aplique los límites nuevos; luego verificar `ps -L -p $(pgrep -x pipewire) -o tid,rtprio,cls,comm` → `pw-data-loop` en SCHED_FIFO.

## 6. Diseño del panel (TUI ASCII, aprobado en chat)
- 6 strips de entrada (gain, pan, mute, solo, cadena FX: gate/comp/EQ/NR/sat/insert) → 2 mixbuses + 2 FX bus (EQ/comp/sat + stereo enhancer) → matriz de ruteo → outs (Zoom 1–2, PCH 3–6, HDMI 7–8) con comp/lim/EQ/feedback-sup → master (LV2; Carla solo si se necesita VST3 concreto).
- Colores ANSI: entradas cyan, mix verde, FX magenta, master rojo, outs amarillo; M=fond rojo, S=fond amarillo.
- Adaptadores de control: TUI (teclado), MCU (servidor MIDI para superficies tipo X-Touch), OSC (UDP, TouchOSC), matriz interna con pw-link.
- Instrumentos virtuales: LV2 synth en filter-chain (Surge XT LV2, MPE para ROLI), FluidSynth standalone (soundfonts), o VST3i en Carla. MIDI por puertos del grafo.
- Plugins: LV2 nativo (lsp/Calf/x42), LADSPA puenteado, VST2/3 y CLAP vía Carla headless+OSC, Faust para DSP propio, ffmpeg/SoX offline.

## 7. Roadmap
1. RT real (restart user@1000 + verificación).
2. Prototipo TS hito 1: `mixtop status` y `mixtop route <src> <dst>` contra PipeWire real.
3. TUI del panel ASCII; presets JSON; buses virtuales; cadena FX por strip (un filter-chain por strip).
4. MCU + OSC; instrumentos MIDI; Zoom F1 dinámica.

## 8. Dónde queda la documentación
- Estructura creada en `~/mixtop/`: `docs/decisions` (ADRs), `docs/reports` (este archivo), `docs/architecture` (panel ASCII, diagramas), `src`, `server`, `presets`.
- Borrador previo en scratchpad: `mixtop/informe-decisiones.md`.
