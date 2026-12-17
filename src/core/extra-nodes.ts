import { spawn, type ChildProcess } from "node:child_process";

let holder: ChildProcess | null = null;

/**
 * Crea nodos extra de PipeWire (PCH line-out, ADC2) desde un cliente pw-cli
 * persistente: mientras viva este proceso, los nodos existen en el grafo.
 */
export function ensureExtraNodes(): void {
  if (holder) return;
  holder = spawn("pw-cli", [], { stdio: ["pipe", "ignore", "ignore"] });
  holder.on("error", () => { holder = null; }); // p.ej. pw-cli no existe (tests en PC)
  holder.unref();
  (holder.stdin as any)?.unref?.();
  const cmds = [
    `create-node api.alsa.pcm.sink { "node.name": "alsa_output.pci-0000_00_1b.0.analog-stereo.manual", "node.description": "PCH Line Out (analog)", "media.class": "Audio/Sink", "api.alsa.pcm.card": "0", "api.alsa.pcm.device": "0", "api.alsa.path": "front:0", "audio.channels": 2 }`,
    `create-node api.alsa.pcm.source { "node.name": "alsa_input.pci-0000_00_1b.0.adc2", "node.description": "ADC2 (Alt Analog)", "media.class": "Audio/Source", "api.alsa.pcm.card": "0", "api.alsa.pcm.device": "2", "audio.channels": 2 }`,
  ];
  for (const c of cmds) holder.stdin?.write(c + "\n");
  holder.on("exit", () => { holder = null; });
}
