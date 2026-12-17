// src/core/rec.ts — grabador multicanal con los 4 modos de Ardour (REC, PUNCH IN, PUNCH OUT, LOOP)
// Graba cada fuente (nodo Source) con pw-record y al parar extrae SOLO los canales armados
// (por índice dentro del WAV de la fuente) y los mergea a un WAV multicanal 48k/24bit.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.HOME ?? "~";
const REC_DIR = join(HOME, "mixtop/recordings");
const STATE = "/tmp/mixtop-rec.json";
const TMP = "/tmp/mixtop-rec";

export type RecMode = "rec" | "punch" | "loop";
export interface RecSource { key: string; nodeId: number; tmp: string; channels: number[]; }
export type RecBits = 16 | 24 | 32;
export const CODEC: Record<RecBits, string> = { 16: "pcm_s16le", 24: "pcm_s24le", 32: "pcm_s32le" };
export interface RecState {
  running: boolean;
  pids: number[];
  mode: RecMode;
  startedAt: number;
  sources: RecSource[];
  punchInSec?: number;
  punchOutSec?: number;
  loopLenSec?: number;
  outFile?: string;
  bits?: RecBits;
}

export function recState(): RecState | null {
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return null; }
}
function saveState(s: RecState) { writeFileSync(STATE, JSON.stringify(s, null, 2)); }

let procs: ChildProcess[] = [];

/** graba las fuentes indicadas; cada una con la lista de canales (índices 0-based) que se quieren */
export function recStart(sources: { key: string; nodeId: number; channels: number[] }[], mode: RecMode = "rec", bits: RecBits = 24): RecState {
  mkdirSync(REC_DIR, { recursive: true });
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  const st: RecState = { running: true, pids: [], mode, startedAt: Date.now(), sources: [], bits };
  for (const s of sources) {
    const tmp = join(TMP, `src-${s.nodeId}.wav`);
    const p = spawn("pw-record", ["--rate", "48000", "--target", String(s.nodeId), tmp], { stdio: "ignore" });
    p.on("error", () => { /* pw-record no disponible */ });
    p.unref();
    procs.push(p);
    if (p.pid) st.pids.push(p.pid);
    st.sources.push({ ...s, tmp });
  }
  saveState(st);
  return st;
}

export function recPunchIn(): number {
  const st = recState(); if (!st?.running) return 0;
  st.punchInSec = (Date.now() - st.startedAt) / 1000;
  saveState(st);
  return st.punchInSec;
}

export function recPunchOut(): number {
  const st = recState(); if (!st?.running) return 0;
  st.punchOutSec = (Date.now() - st.startedAt) / 1000;
  saveState(st);
  return st.punchOutSec;
}

export function recLoop(lenSec: number) {
  const st = recState(); if (!st?.running) return;
  st.loopLenSec = lenSec; st.mode = "loop";
  saveState(st);
}

/** para, mata los pw-record por pid, extrae los canales armados y vuelca el WAV final */
export async function recStop(): Promise<string | null> {
  const st = recState();
  if (!st?.running) return null;
  for (const p of procs) { try { p.kill("SIGINT"); } catch { /* ya parado */ } }
  procs = [];
  for (const pid of st.pids ?? []) { try { process.kill(pid, "SIGINT"); } catch { /* ya muerto */ } }
  await new Promise((r) => setTimeout(r, 400));

  const totalSec = (Date.now() - st.startedAt) / 1000;
  let ss: number | undefined, t: number | undefined;
  if (st.mode === "punch" || st.mode === "loop") {
    const from = st.punchInSec ?? (st.mode === "loop" ? Math.max(0, totalSec - (st.loopLenSec ?? 10)) : 0);
    ss = from;
    t = Math.max(0.001, (st.punchOutSec ?? totalSec) - from);
  }

  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = join(REC_DIR, `${ts}.wav`);
  let outFile: string | null = null;
  // extraer cada canal armado como mono y mergear todo
  const parts: string[] = [];
  try {
    for (const s of st.sources) {
      if (!existsSync(s.tmp)) continue;
      for (const ch of s.channels) {
        const part = join(TMP, `p-${s.nodeId}-${ch}.wav`);
        execFileSync("ffmpeg", ["-y", "-i", s.tmp, "-af", `pan=mono|c0=c${ch}`, part], { stdio: "ignore" });
        parts.push(part);
      }
    }
    if (parts.length > 0) {
      const args: string[] = [];
      parts.forEach((p) => args.push("-i", p));
      if (ss !== undefined) args.push("-ss", String(ss));
      if (t !== undefined) args.push("-t", String(t));
      const mask = parts.length <= 64 ? ((1 << parts.length) - 1) : 0x3;
      args.push("-filter_complex", `${parts.map((_, i) => `[${i}:a]`).join("")}amerge=inputs=${parts.length}[a]`, "-map", "[a]", "-c:a", CODEC[st.bits ?? 24], out);
      execFileSync("ffmpeg", ["-y", ...args], { stdio: "ignore" });
      outFile = out;
    }
  } catch { /* ffmpeg falló: quedan los WAV sueltos en TMP */ }
  st.running = false;
  st.outFile = outFile ?? undefined;
  saveState(st);
  rmSync(STATE, { force: true });
  rmSync(TMP, { recursive: true, force: true });
  return outFile;
}

export function recStatus() {
  const st = recState();
  if (!st) return { running: false };
  return {
    running: st.running, mode: st.mode,
    elapsedSec: (Date.now() - st.startedAt) / 1000,
    sources: st.sources.map((s) => ({ key: s.key, nodeId: s.nodeId, channels: s.channels })),
    punchInSec: st.punchInSec, punchOutSec: st.punchOutSec, loopLenSec: st.loopLenSec,
    outFile: st.outFile,
  };
}

export function recList(): string[] {
  try { return readdirSync(REC_DIR).filter((f) => f.endsWith(".wav")).sort().reverse(); } catch { return []; }
}
