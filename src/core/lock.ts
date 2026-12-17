// src/core/lock.ts — una sola instancia TUI/reconciliador a la vez (Fase 0)
// El lock guarda el PID: si el dueño murió (timeout, ssh caído), se roba el lock.
import { openSync, closeSync, unlinkSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCK = join(tmpdir(), "mixtop.lock");

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function acquireLock(): boolean {
  for (let intento = 0; intento < 2; intento++) {
    try {
      const fd = openSync(LOCK, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      // ya existe: ¿sigue vivo el dueño?
      try {
        const pid = Number(readFileSync(LOCK, "utf8").trim());
        if (pid && pidAlive(pid)) return false;
      } catch { /* lock corrupto */ }
      try { unlinkSync(LOCK); } catch { /* carreras */ }
    }
  }
  return false;
}

export function releaseLock() {
  try {
    const pid = Number(readFileSync(LOCK, "utf8").trim());
    if (pid === process.pid) unlinkSync(LOCK);
  } catch { /* ya no está */ }
}
