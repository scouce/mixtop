import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface PwNode {
  id: number;
  name: string;
  description: string;
  mediaClass: string;
}

export interface PwPort {
  id: number;
  nodeId: number;
  name: string;
  direction: string; // "input" | "output"
  channel?: string;
  path?: string; // object.path estable (hwKey)
}

export async function dump(): Promise<any[]> {
  // encoding buffer: pw-dump puede emitir bytes crudos dentro de strings y varios arrays JSON concatenados
  const { stdout } = await run("pw-dump", [], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024 } as any);
  let buf = stdout as unknown as Buffer;
  // saneado a nivel de BYTES:
  //  - fuera bytes de control (<0x20 salvo \n y \t, y 0x7f)
  //  - patrón roto "\u00XX"=<basura>: el escape \u00XX" es válido; se conserva y se borra
  //    la basura que sigue hasta la siguiente comilla/coma/salto (sin consumir el delimitador)
  {
    const out: number[] = [];
    let i = 0;
    while (i < buf.length) {
      const b = buf[i];
      if (b === 0x5c && buf[i+1] === 0x75 && buf[i+2] === 0x30 && buf[i+3] === 0x30 &&
          buf[i+4] !== undefined && buf[i+5] !== undefined && buf[i+6] === 0x22) {
        out.push(b, buf[i+1], buf[i+2], buf[i+3], buf[i+4], buf[i+5], 0x22);
        i += 7;
        while (i < buf.length && buf[i] !== 0x22 && buf[i] !== 0x2c && buf[i] !== 0x0a) i++;
        continue;
      }
      if (b < 0x20 && b !== 0x0a && b !== 0x09) { i++; continue; }
      if (b === 0x7f) { i++; continue; }
      out.push(b); i++;
    }
    buf = Buffer.from(out);
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  // pw-dump puede emitir VARIOS arrays JSON concatenados: se parsean todos y se concatenan
  const all: any[] = [];
  let pos = 0;
  while (true) {
    const start = text.indexOf("[", pos);
    if (start < 0) break;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) break;
    try { const arr = JSON.parse(text.slice(start, end + 1)); if (Array.isArray(arr)) all.push(...arr); } catch { /* bloque roto: se salta */ }
    pos = end + 1;
  }
  return all;
}

export async function listNodes(): Promise<PwNode[]> {
  const d = await dump();
  return d
    .filter((o) => o.type === "PipeWire:Interface:Node")
    .map((o) => ({
      id: o.id,
      name: o.info?.props?.["node.name"] ?? "?",
      description: o.info?.props?.["node.description"] ?? "",
      mediaClass: o.info?.props?.["media.class"] ?? "",
    }));
}

export async function listPorts(nodeId?: number): Promise<PwPort[]> {
  const d = await dump();
  // mapa nodo → node.name para componer hwKey estable cuando no hay object.path
  const nodeName = new Map<number, string>();
  for (const o of d) {
    if (o.type === "PipeWire:Interface:Node") nodeName.set(o.id, o.info?.props?.["node.name"] ?? "");
  }
  return d
    .filter((o) => o.type === "PipeWire:Interface:Port")
    .map((o) => {
      const props = o.info?.props ?? {};
      const nid = props["node.id"];
      return {
        id: o.id,
        nodeId: nid,
        name: props["port.name"] ?? "",
        direction: o.info?.direction ?? "",
        channel: props["audio.channel"],
        // hwKey SIEMPRE node.name:port.name: object.path (alsa:pcm:X:hw:Y...) incluye nº de tarjeta y cambia entre reinicios
        path: `${nodeName.get(nid) ?? nid}:${props["port.name"] ?? ""}`,
      };
    })
    .filter((p) => nodeId === undefined || p.nodeId === nodeId);
}

export interface PwLink {
  outPort: number;
  inPort: number;
}

export async function listLinks(): Promise<PwLink[]> {
  const d = await dump();
  return d
    .filter((o) => o.type === "PipeWire:Interface:Link")
    .map((o) => ({
      outPort: o.info?.props?.["link.output.port"] ?? o.info?.props?.["output-port"],
      inPort: o.info?.props?.["link.input.port"] ?? o.info?.props?.["input-port"],
    }));
}

export async function link(outPort: number, inPort: number): Promise<void> {
  await run("pw-link", [String(outPort), String(inPort)]);
}

export async function unlink(outPort: number, inPort: number): Promise<void> {
  await run("pw-link", ["-d", String(outPort), String(inPort)]);
}

export async function setVolume(nodeId: number, vol: number): Promise<void> {
  await run("wpctl", ["set-volume", String(nodeId), String(vol)]);
}

export async function setMute(nodeId: number, mute: boolean): Promise<void> {
  await run("wpctl", ["set-mute", String(nodeId), mute ? "true" : "false"]);
}
