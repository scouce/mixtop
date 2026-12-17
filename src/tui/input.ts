// src/tui/input.ts — teclado raw + ratón SGR 1006, 0 dependencias (Fase 0)
import { emitKeypressEvents } from "node:readline";

export type KeyEvent = { name: string; seq: string };
export type MouseEvent = { btn: number; x: number; y: number; type: "press" | "release" | "drag" | "wheel" };
export type InputEvent = { kind: "key"; key: KeyEvent } | { kind: "mouse"; mouse: MouseEvent };

export class Input {
  private buf = "";
  constructor(private stdin: NodeJS.ReadStream, private onEvent: (e: InputEvent) => void) {
    try { stdin.setRawMode(true); } catch { /* stdin sin TTY (tests) */ }
    emitKeypressEvents(stdin);
    stdin.on("keypress", (_ch: string, key: any) => {
      if (key?.name) onEvent({ kind: "key", key: { name: key.name, seq: key.sequence ?? "" } });
    });
    stdin.on("data", (d: Buffer) => this.feed(d.toString("utf8")));
  }

  // parsea secuencias SGR de ratón pendientes en el buffer (el resto ya lo gestiona keypress)
  private feed(s: string) {
    this.buf += s;
    let m: RegExpExecArray | null;
    const re = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
    let last = 0;
    while ((m = re.exec(this.buf))) {
      const btn = Number(m[1]);
      const type = m[4] === "m" ? "release" : btn === 64 || btn === 65 ? "wheel" : (btn & 32) ? "drag" : "press";
      this.onEvent({ kind: "mouse", mouse: { btn: btn & 31, x: Number(m[2]), y: Number(m[3]), type } });
      last = re.lastIndex;
    }
    this.buf = this.buf.slice(last);
  }

  destroy() { try { this.stdin.setRawMode(false); } catch { /* noop */ } }
}
