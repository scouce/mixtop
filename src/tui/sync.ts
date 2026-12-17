// src/tui/sync.ts — sincronización multi-instancia de la TUI por socket unix.
// La instancia que tiene el lock ejerce de servidor: emite cada frame ANSI completo
// y recibe eventos de teclado/ratón de los clientes. Un segundo `mixtop tui` (p.ej. por SSH)
// se conecta como cliente: pinta los frames del servidor y le reenvía su input → ambas
// pantallas quedan sincronizadas y controlan la misma sesión.
import { createServer, createConnection, type Socket } from "node:net";
import { unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SOCK_PATH = join(tmpdir(), "mixtop-tui.sock");

type WireMsg = { t: "frame"; frame: string } | { t: "input"; ev: unknown } | { t: "resize"; w: number; h: number };

export class SyncServer {
  private clients = new Set<Socket>();
  private srv: ReturnType<typeof createServer>;

  constructor(onInput: (ev: any) => void, onResize: (w: number, h: number) => void, onClientsChanged?: (n: number) => void) {
    try { unlinkSync(SOCK_PATH); } catch { /* no existía */ }
    this.srv = createServer((s) => {
      this.clients.add(s);
      onClientsChanged?.(this.clients.size);
      let buf = "";
      s.on("data", (d) => {
        buf += d.toString("utf8");
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          try {
            const m = JSON.parse(line) as WireMsg;
            if (m.t === "input") onInput(m.ev);
            else if (m.t === "resize") onResize(m.w, m.h);
          } catch { /* línea corrupta */ }
        }
      });
      const drop = () => { this.clients.delete(s); onClientsChanged?.(this.clients.size); };
      s.on("close", drop); s.on("error", drop);
    });
    this.srv.listen(SOCK_PATH);
  }

  broadcastFrame(frame: string) {
    if (!this.clients.size) return;
    const msg = JSON.stringify({ t: "frame", frame } satisfies WireMsg) + "\n";
    for (const c of this.clients) { try { c.write(msg); } catch { /* se cayó */ } }
  }

  close() {
    for (const c of this.clients) { try { c.destroy(); } catch { /* noop */ } }
    try { this.srv.close(); } catch { /* noop */ }
    try { unlinkSync(SOCK_PATH); } catch { /* noop */ }
  }
}

/** cliente: devuelve el socket conectado o null si no hay servidor */
export function connectClient(onFrame: (f: string) => void): Socket | null {
  if (!existsSync(SOCK_PATH)) return null;
  try {
    const s = createConnection(SOCK_PATH);
    let buf = "";
    s.on("data", (d) => {
      buf += d.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try {
          const m = JSON.parse(line) as WireMsg;
          if (m.t === "frame") onFrame(m.frame);
        } catch { /* corrupto */ }
      }
    });
    s.on("error", () => { /* el servidor murió: el cliente muere con él */ process.exit(0); });
    return s;
  } catch { return null; }
}

export function sendInput(s: Socket, ev: unknown) {
  try { s.write(JSON.stringify({ t: "input", ev } satisfies WireMsg) + "\n"); } catch { /* noop */ }
}
export function sendResize(s: Socket, w: number, h: number) {
  try { s.write(JSON.stringify({ t: "resize", w, h } satisfies WireMsg) + "\n"); } catch { /* noop */ }
}
