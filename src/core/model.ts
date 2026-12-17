import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface ChannelModel {
  id: string;          // "in-1"… estable dentro del preset
  hwKey?: string;      // clave física estable (ej. path ALSA del puerto) → canal fijo
  name: string;        // renombrable
  hwId: string;        // texto pequeño del dispositivo
  nodeId: number;      // nodo PipeWire actual (-1 si offline)
  portId: number;      // puerto actual (-1 si offline)
  vol: number;
  muted: boolean;
  row: 0 | 1;          // 0 = fila fija (6–8), 1 = dinámica
  color: string;
  kind: "in" | "out" | "mix" | "fx" | "master" | "aux";
}

export interface Preset {
  version: 1 | 2;
  name: string;
  masterVol: number;
  channels: ChannelModel[];
  // v2: rutas como pares de hwKey (port.path estable) [out, in]
  links?: [string, string][];
}

export function presetLinks(p: Preset): [string, string][] {
  return p.links ?? [];
}

const PRESET_DIR = join(process.env.HOME ?? "~", "mixtop", "presets");

export function presetPath(name = "default"): string {
  return join(PRESET_DIR, `${name}.json`);
}

export function listPresets(): string[] {
  if (!existsSync(PRESET_DIR)) return [];
  return readdirSync(PRESET_DIR).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));
}

export function loadPreset(name = "default"): Preset | null {
  const p = presetPath(name);
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, "utf8"));
    if (!Array.isArray(raw.links)) raw.links = []; // migración v1 → v2
    return raw as Preset;
  } catch { return null; }
}

export function savePreset(preset: Preset, name = "default"): void {
  mkdirSync(PRESET_DIR, { recursive: true });
  writeFileSync(presetPath(name), JSON.stringify(preset, null, 2));
}
