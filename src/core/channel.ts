// src/core/channel.ts — entidad Channel: encapsula un ChannelModel + sus operaciones
// Motivo: hoy la lógica de un canal está dispersa en panel.ts (setVolFromY, onKey, saveSoon…).
// Al moverla aquí, el canal sabe cómo cambiar su propio estado y notificar a PipeWire.
import type { ChannelModel } from "./model.js";
import { setVolume, setMute } from "./pipewire.js";

export class Channel {
  constructor(public model: ChannelModel) {}

  /** Cambia el volumen (0..1) y lo aplica en PipeWire si el nodo está online. */
  async setVol(v: number): Promise<void> {
    this.model.vol = Math.max(0, Math.min(1, v)); // clamp: el estado nunca queda fuera de rango
    if (this.model.nodeId > 0) await setVolume(this.model.nodeId, this.model.vol);
  }

  /** Sube/baja volumen en un delta (para teclas +/-). */
  async adjustVol(delta: number): Promise<void> {
    await this.setVol(this.model.vol + delta);
  }

  /** Invierte el mute y lo aplica en PipeWire si el nodo está online. */
  async toggleMute(): Promise<void> {
    this.model.muted = !this.model.muted;
    if (this.model.nodeId > 0) await setMute(this.model.nodeId, this.model.muted);
  }

  /** ¿El canal tiene nodo PipeWire asignado ahora mismo? */
  get online(): boolean {
    return this.model.nodeId > 0;
  }
}
