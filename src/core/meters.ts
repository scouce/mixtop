// src/core/meters.ts — niveles de entrada POR CANAL.
// Un pw-record por nodo (a stdout, raw tras la cabecera WAV) y calculamos el pico
// de cada canal del stream por separado → cada strip muestra SU canal (AUX0..5, FL/FR...).
import { spawn, type ChildProcess } from "node:child_process";

const levels = new Map<number, number[]>();   // nodeId -> pico por canal (0..1)
const procs = new Map<number, ChildProcess>();
const nCh = new Map<number, number>();        // nodeId -> nº de canales del stream
const lastData = new Map<number, number>();   // nodeId -> timestamp del último dato
setInterval(() => {
  const now = Date.now();
  for (const [nodeId, p] of procs) {
    const t = lastData.get(nodeId) ?? 0;
    if (now - t > 1500) { try { p.kill("SIGKILL"); } catch { /* ya muerto */ } procs.delete(nodeId); startMeter(nodeId, nCh.get(nodeId) ?? 2); }
  }
}, 1000).unref();

/** índice de canal dentro del stream a partir del hwKey (…:capture_AUX3 → 3, …:capture_FR → 1) */
export function channelIndexOf(path: string): number {
  const m = /AUX(\d+)/.exec(path);
  if (m) return Number(m[1]);
  const k = /(FL|FR|RL|RR|C|LFE)$/.exec(path)?.[1] ?? "";
  const map: Record<string, number> = { FL: 0, FR: 1, RL: 2, RR: 3, C: 4, LFE: 5 };
  return map[k] ?? 0;
}

export function startMeter(nodeId: number, channels = 2): void {
  if (procs.has(nodeId)) return;
  if (channels < 1) channels = 1;
  nCh.set(nodeId, channels);
  const p = spawn("pw-record", ["--rate", "48000", "--target", String(nodeId), "-"], { stdio: ["ignore", "pipe", "ignore"] });
  procs.set(nodeId, p);
  let buf = Buffer.alloc(0);
  let last = 0;
  p.stdout?.on("data", (c: Buffer) => {
    lastData.set(nodeId, Date.now());
    buf = Buffer.concat([buf, c]);
    // pw-record con "-" emite s16le CRUDO (sin cabecera WAV): se parsea desde el byte 0
    const ch = nCh.get(nodeId) ?? 2;
    const frame = ch * 2; // s16 estéreo… por canal = 2 bytes
    const n = Math.floor(buf.length / frame) * frame;
    if (n === 0) return;
    const peaks = new Array(ch).fill(0);
    for (let i = 0; i < n; i += 2) {
      const ci = (i / 2) % ch;
      const v = Math.abs(buf.readInt16LE(i));
      if (v > peaks[ci]) peaks[ci] = v;
    }
    buf = buf.subarray(n);
    const now = Date.now();
    const dt = (now - last) / 1000 || 0.1;
    last = now;
    const prev = levels.get(nodeId) ?? new Array(ch).fill(0);
    levels.set(nodeId, peaks.map((pk, i) => Math.max(pk / 32768, (prev[i] ?? 0) * Math.pow(0.05, dt))));
  });
  p.on("exit", () => { procs.delete(nodeId); });
}

/** pico del canal `ch` del nodo (0..1); si no hay datos de ese canal, el del canal 0 */
export function getLevel(nodeId: number, ch = 0): number {
  const a = levels.get(nodeId);
  if (!a) return 0;
  return a[ch] ?? a[0] ?? 0;
}

export function meterChar(level: number): string {
  const blocks = "▁▂▃▄▅▆▇█";
  return blocks[Math.max(0, Math.min(7, Math.floor(level * 8)))];
}
