// src/tui/ansi.ts — renderer ANSI propio, 0 dependencias (Fase 0)
// Doble buffer con diff: solo se escriben las celdas cambiadas.

export interface Style { fg?: string; bg?: string; bold?: boolean; }
export interface Cell { ch: string; fg: string; bg: string; bold: boolean; }

const ESC = "\x1b[";

export class Screen {
  w: number; h: number;
  private prev: Cell[][]; private next: Cell[][];
  private out: NodeJS.WriteStream;
  private onResize: () => void;

  constructor(out: NodeJS.WriteStream, onResize: () => void) {
    this.out = out; this.onResize = onResize;
    this.w = out.columns || 80; this.h = out.rows || 24;
    this.prev = this.blank(); this.next = this.blank();
    out.write(ESC + "?1049h");      // alternate screen
    out.write(ESC + "?25l");        // cursor oculto
    out.write(ESC + "?1002h" + ESC + "?1006h"); // ratón: drag + SGR extendido
    out.on("resize", () => { this.w = out.columns || 80; this.h = out.rows || 24; this.prev = this.blank(); this.onResize(); this.render(); });
  }

  private blank(): Cell[][] {
    const c = (): Cell => ({ ch: " ", fg: "#e5e7eb", bg: "#000000", bold: false });
    return Array.from({ length: this.h }, () => Array.from({ length: this.w }, c));
  }

  clear() { this.next = this.blank(); }

  put(x: number, y: number, text: string, st: Style = {}) {
    for (let i = 0; i < text.length; i++) {
      const cx = x + i;
      if (y < 0 || y >= this.h || cx < 0 || cx >= this.w) continue;
      this.next[y][cx] = { ch: text[i], fg: st.fg ?? "#e5e7eb", bg: st.bg ?? "#000000", bold: st.bold ?? false };
    }
  }

  box(x: number, y: number, w: number, h: number, st: Style = {}, title?: string) {
    const fg = st.fg ?? "#9ca3af";
    const line = (cx: number, cy: number, ch: string) => { if (cx>=x&&cx<x+w&&cy>=y&&cy<y+h) this.next[cy][cx] = { ch, fg, bg: st.bg ?? "#000000", bold: st.bold ?? false }; };
    for (let i = 0; i < w; i++) { line(x + i, y, "─"); line(x + i, y + h - 1, "─"); }
    for (let j = 0; j < h; j++) { line(x, y + j, "│"); line(x + w - 1, y + j, "│"); }
    line(x, y, "┌"); line(x + w - 1, y, "┐"); line(x, y + h - 1, "└"); line(x + w - 1, y + h - 1, "┘");
    if (title) this.put(x + 2, y, " " + title + " ", { fg, bold: true });
  }

  render() {
    const chunks: string[] = [];
    let cur: Style | null = null;
    const styleOf = (c: Cell): Style => ({ fg: c.fg, bg: c.bg, bold: c.bold });
    const sameStyle = (a: Style | null, b: Style) => a && a.fg === b.fg && a.bg === b.bg && a.bold === b.bold;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const p = this.prev[y][x], n = this.next[y][x];
        if (p.ch === n.ch && p.fg === n.fg && p.bg === n.bg && p.bold === n.bold) continue;
        const st = styleOf(n);
        if (!sameStyle(cur, st)) {
          chunks.push(`${ESC}0${st.bold ? ";1" : ""}${ESC}38;2;${hex(st.fg)}m${ESC}48;2;${hex(st.bg)}m`);
          cur = st;
        }
        chunks.push(`${ESC}${y + 1};${x + 1}H${n.ch}`);
      }
    }
    if (chunks.length) this.out.write(chunks.join(""));
    this.prev = this.next.map((r) => r.map((c) => ({ ...c })));
  }

  /** repinta TODA la pantalla como un string ANSI autocontenido (para clientes remotos) */
  frame(): string {
    const chunks: string[] = [ESC + "H"];
    let cur: Style | null = null;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const n = this.next[y][x];
        const st: Style = { fg: n.fg, bg: n.bg, bold: n.bold };
        if (!cur || cur.fg !== st.fg || cur.bg !== st.bg || cur.bold !== st.bold) {
          chunks.push(`${ESC}0${st.bold ? ";1" : ""}${ESC}38;2;${hex(st.fg)}m${ESC}48;2;${hex(st.bg)}m`);
          cur = st;
        }
        chunks.push(`${ESC}${y + 1};${x + 1}H${n.ch}`);
      }
    }
    return chunks.join("");
  }

  resize(w: number, h: number) {
    this.w = w; this.h = h;
    this.prev = this.blank(); this.next = this.blank();
    this.out.write(ESC + "2J" + ESC + "H"); // limpiar restos del tamaño anterior
    this.render();
  }

  destroy() {
    this.out.write(ESC + "?1002l" + ESC + "?1006l");
    this.out.write(ESC + "0m" + ESC + "?25h" + ESC + "?1049l");
  }
}

function hex(c?: string): string {
  const m = c ? /^#([0-9a-f]{6})$/i.exec(c) : null;
  if (!m) return "e5e7eb";
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
}
