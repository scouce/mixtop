// src/core/stats.ts — estadísticas del sistema para el header/paneles (Fase 0)
// Fuentes: /proc (cpu, mem, disco, red, procesos) + pw-dump (reloj del grafo). 0 deps.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dump } from "./pipewire.js";

export interface SysStats {
  cpuPct: number;            // cpu total 0..100 (muestra en 1 s)
  memUsedMb: number; memTotalMb: number;
  diskFreeGb: number; diskTotalGb: number;
  netRxKb: number; netTxKb: number; // deltas por segundo
  latencyMs: number; rate: number; quantum: number;
  xruns: number;
  procs: { name: string; pid: number; cpuPct: number; rt: boolean }[];
}

let prevCpu: { idle: number; total: number } | null = null;
let prevNet: { rx: number; tx: number; t: number } | null = null;
let prevProc: Map<number, { ticks: number; t: number }> | null = null;

function readFirstLine(p: string): string {
  try { return readFileSync(p, "utf8").split("\n")[0] ?? ""; } catch { return ""; }
}

export async function readStats(): Promise<SysStats> {
  // cpu total
  const cpuLine = readFirstLine("/proc/stat").split(/\s+/).slice(1).map(Number);
  const idle = cpuLine[3] + cpuLine[4];
  const total = cpuLine.reduce((a, b) => a + b, 0);
  let cpuPct = 0;
  if (prevCpu && total > prevCpu.total) cpuPct = 100 * (1 - (idle - prevCpu.idle) / (total - prevCpu.total));
  prevCpu = { idle, total };

  // mem
  const meminfo = readFileSyncSafe("/proc/meminfo");
  const memTotalMb = Number(/MemTotal:\s+(\d+)/.exec(meminfo)?.[1] ?? 0) / 1024;
  const memAvailMb = Number(/MemAvailable:\s+(\d+)/.exec(meminfo)?.[1] ?? 0) / 1024;

  // disco (unidad raíz)
  let diskFreeGb = 0, diskTotalGb = 0;
  try {
    const s = statSync("/");
    const { bsize, blocks, bavail } = s as any;
    diskTotalGb = (bsize * blocks) / 1e9; diskFreeGb = (bsize * bavail) / 1e9;
  } catch { /* no crítico */ }

  // red (todas las interfaces, deltas/s)
  let rx = 0, tx = 0;
  try {
    for (const f of readdirSync("/sys/class/net")) {
      if (f === "lo") continue;
      rx += Number(readFileSyncSafe(`/sys/class/net/${f}/statistics/rx_bytes`).trim() || 0);
      tx += Number(readFileSyncSafe(`/sys/class/net/${f}/statistics/tx_bytes`).trim() || 0);
    }
  } catch { /* no crítico */ }
  const now = Date.now();
  let netRxKb = 0, netTxKb = 0;
  if (prevNet && now > prevNet.t) {
    netRxKb = ((rx - prevNet.rx) / 1024) / ((now - prevNet.t) / 1000);
    netTxKb = ((tx - prevNet.tx) / 1024) / ((now - prevNet.t) / 1000);
  }
  prevNet = { rx, tx, t: now };

  // reloj del grafo + xruns (pw-dump); cpu por proceso audio vía /proc
  let rate = 48000, quantum = 1024, xruns = 0;
  try {
    const d = await dump();
    for (const o of d) {
      const p = o?.info?.props;
      if (p?.["default.clock.rate"]) rate = Number(p["default.clock.rate"]);
      if (p?.["default.clock.quantum"]) quantum = Number(p["default.clock.quantum"]);
    }
  } catch { /* offline */ }
  xruns = countXruns();

  const ap = audioProcs(prevProc);
  const procs = ap.list;
  prevProc = new Map([...ap.ticks].map(([pid, ticks]) => [pid, { ticks, t: Date.now() }]));

  return {
    cpuPct, memUsedMb: memTotalMb - memAvailMb, memTotalMb,
    diskFreeGb, diskTotalGb, netRxKb, netTxKb,
    latencyMs: rate > 0 ? (quantum / rate) * 1000 : 0, rate, quantum, xruns, procs,
  };
}

function readFileSyncSafe(p: string): string {
  try { return readFileSync(p, "utf8"); } catch { return ""; }
}

const AUDIO_PROC = /pipewire|wireplumber|pw-loopback|pw-record|pw-play|jackd|ffmpeg|mixtop|carla|sushi/i;

function audioProcs(prev: Map<number, { ticks: number; t: number }> | null): { list: SysStats["procs"]; ticks: Map<number, number> } {
  const out: SysStats["procs"] = [];
  const nowMs = Date.now();
  const ticksByPid = new Map<number, number>();
  try {
    for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
      const cmd = readFileSyncSafe(`/proc/${pid}/cmdline`).replace(/\0/g, " ").trim();
      if (!AUDIO_PROC.test(cmd)) continue;
      const name = cmd.split(/\s+/)[0].split("/").pop() ?? cmd;
      // cpu% aproximada: utime+stime delta sobre 1s (aprox con prev)
      const stat = readFileSyncSafe(`/proc/${pid}/stat`).split(" ");
      const utime = Number(stat[13] ?? 0), stime = Number(stat[14] ?? 0);
      const ticks = utime + stime;
      let cpuPct = 0;
      const pv = prev?.get(Number(pid));
      if (pv && nowMs > pv.t) cpuPct = ((ticks - pv.ticks) / 100) / ((nowMs - pv.t) / 1000) * 100; // ticks@100Hz / dt real
      ticksByPid.set(Number(pid), ticks);
      // RT: clase de scheduling
      const sched = readFileSyncSafe(`/proc/${pid}/sched`);
      const rt = /\(FIFO|RR\)/.test(sched.split("\n")[0] ?? "");
      out.push({ name: `${name} ${pid}`, pid: Number(pid), cpuPct, rt });
    }
  } catch { /* no crítico */ }
  return { list: out, ticks: ticksByPid };
}

function countXruns(): number {
  // xruns de pipewire en el journal del usuario (best-effort, cache 5 s)
  try {
    const out = execFileSync("journalctl", ["--user", "-u", "pipewire", "--since", "-1h", "--no-pager", "-q"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return (out.match(/xrun/gi) || []).length;
  } catch { return 0; }
}
