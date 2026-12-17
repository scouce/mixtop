import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";

const PIDFILE = "/tmp/mixtop-test.pids";

// Generadores de señal de test y AUX streaming: ffmpeg genera, pw-play lo manda a PipeWire
const procs: ChildProcess[] = [];

function savePid(p: ChildProcess): void {
  if (p.pid) appendFileSync(PIDFILE, p.pid + "\n");
}

function playLavfi(lavfi: string, target?: number): void {
  const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", lavfi, "-f", "wav", "pipe:1"], { stdio: ["ignore", "pipe", "ignore"] });
  const play = spawn("pw-play", target ? ["--rate", "48000", "--target", String(target), "-"] : ["--rate", "48000", "-"], { stdio: ["pipe", "ignore", "ignore"] });
  ff.stdout?.pipe(play.stdin!);
  procs.push(ff, play);
  savePid(ff);
  savePid(play);
  writeFileSync(AUX_PIDFILE, String(ff.pid));
}

export function startSine(freq = 440, target?: number): void {
  playLavfi(`sine=frequency=${freq}:sample_rate=48000`, target);
}

export function startPinkNoise(target?: number): void {
  playLavfi("anoisesrc=color=pink:sample_rate=48000:amplitude=0.5", target);
}

export const AUX_PIDFILE = "/tmp/mixtop-aux.pid";

export function auxRunning(): boolean {
  if (!existsSync(AUX_PIDFILE)) return false;
  const pid = Number(readFileSync(AUX_PIDFILE, "utf8").trim());
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function toggleAux(src: string): boolean {
  if (auxRunning()) { stopAllTests(); return false; }
  startAuxStream(src);
  return true;
}

export function startAuxStream(src: string): void {
  // src: URL web o archivo local; entra como stream de PipeWire vía wav→pw-play (en bucle si es archivo)
  const isFile = !/^https?:\/\//.test(src);
  const args = ["-hide_banner", "-loglevel", "error"];
  if (isFile) args.push("-stream_loop", "-1");
  args.push("-re", "-i", src, "-f", "wav", "pipe:1");
  const ff = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore"] });
  const play = spawn("pw-play", ["--rate", "48000", "-"], { stdio: ["pipe", "ignore", "ignore"] });
  ff.stdout?.pipe(play.stdin!);
  procs.push(ff, play);
  savePid(ff);
  savePid(play);
}

export function stopAllTests(): number {
  let n = 0;
  for (const p of procs.splice(0)) { try { p.kill("SIGKILL"); n++; } catch {} }
  if (existsSync(PIDFILE)) {
    for (const line of readFileSync(PIDFILE, "utf8").split("\n")) {
      const pid = Number(line.trim());
      if (pid > 0) { try { process.kill(pid, "SIGKILL"); n++; } catch {} }
    }
    writeFileSync(PIDFILE, "");
  }
  return n;
}
