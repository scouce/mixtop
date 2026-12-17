// src/core/fx.ts — inserto de efectos (reverb + ampli) entre un bus FX y una salida física.
// Pipeline: pw-cat(rec, target=FX) | ffmpeg -af <filter> | pw-cat(play, target=SALIDA)
// Al activar, se deslinkan los enlaces directos FX->SALIDA (para no duplicar dry+wet);
// al desactivar se restauran con el reconciliador del preset.
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { dump, listNodes, listPorts, listLinks, unlink, link } from "./pipewire.js";
import { loadPreset, presetLinks } from "./model.js";
import { reconcile } from "./reconcile.js";

const STATE = "/tmp/mixtop-fx.json";

export interface FxState {
  running: boolean;
  pid?: number;
  fxNodeId?: number;
  fxNodeName?: string;
  outNodeId?: number;
  outNodeName?: string;
  filter: string;
  removedLinks: { outPort: number; inPort: number }[];
  startedAt?: number;
}

export const DEFAULT_FILTER = "aecho=0.8:0.6:60|100:0.3|0.25,volume=5dB";

export function fxState(): FxState | null {
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return null; }
}
function saveState(s: FxState) { writeFileSync(STATE, JSON.stringify(s, null, 2)); }

function nodeIdByName(name: string): number | undefined {
  return undefined; // placeholder, resuelto en fxOn con listNodes
}

/** activa el inserto: FX -> ffmpeg(filter) -> SALIDA */
export async function fxOn(presetName: string, filter: string = DEFAULT_FILTER): Promise<FxState> {
  await fxOff(false); // limpia uno previo si lo hay
  const preset = loadPreset(presetName);
  const nodes = await listNodes();
  const fxCh = (preset?.channels ?? []).find((c) => c.kind === "fx");
  const outCh = (preset?.channels ?? []).find((c) => c.kind === "out" && /f4|main/i.test(c.id));
  const fxName = (fxCh?.hwKey ?? "mixtop.FX1").split(":")[0];
  const outName = (outCh?.hwKey ?? "").split(":")[0];
  const fxNode = nodes.find((n) => n.name === fxName);
  const outNode = nodes.find((n) => n.name === outName);
  if (!fxNode || !outNode) throw new Error(`no encuentro nodos FX (${fxName}) o salida (${outName})`);

  // deslinkar enlaces directos FX.out -> SALIDA.in para que solo suene el wet
  const ports = await listPorts();
  const links = await listLinks();
  const fxOutPorts = new Set(ports.filter((p) => p.nodeId === fxNode.id && p.direction === "output").map((p) => p.id));
  const outInPorts = new Set(ports.filter((p) => p.nodeId === outNode.id && p.direction === "input").map((p) => p.id));
  const removed: { outPort: number; inPort: number }[] = [];
  for (const l of links) {
    if (fxOutPorts.has(l.outPort) && outInPorts.has(l.inPort)) {
      await unlink(l.outPort, l.inPort).catch(() => {});
      removed.push({ outPort: l.outPort, inPort: l.inPort });
    }
  }

  const rate = 48000, ch = 2;
  // pw-record/pw-play con - (stdin/stdout) y --target: wireplumber auto-linka de forma fiable
  const cmd = `pw-record --rate 48000 --target ${fxNode.id} -` +
    ` | ffmpeg -hide_banner -loglevel error -f s16le -ar ${rate} -ac ${ch} -i - -af '${filter.replace(/'/g, "")}' -f s16le -ar ${rate} -ac ${ch} -` +
    ` | pw-play --rate 48000 --target ${outNode.id} -`;
  const p = spawn("/bin/bash", ["-c", cmd], { stdio: "ignore", detached: true });
  p.unref();

  // esperar a que aparezcan los streams pw-cat y enlazarlos a mano (el auto-link del target falla a veces)
  await new Promise((r) => setTimeout(r, 1200));
  try {
    const d = await dump();
    const ports2 = await listPorts();
    // puede haber varios streams con el mismo target (p.ej. los medidores del TUI):
    // nos quedamos con el último (el más reciente = el que acabamos de lanzar)
    const recNode = d.filter((o) => o.type === "PipeWire:Interface:Node" && o.info?.props?.["node.name"] === "pw-record" && String(o.info?.props?.["target.object"]) === String(fxNode.id)).pop();
    const playNode = d.filter((o) => o.type === "PipeWire:Interface:Node" && o.info?.props?.["node.name"] === "pw-play" && String(o.info?.props?.["target.object"]) === String(outNode.id)).pop();
    const links2 = await listLinks();
    const linked = new Set(links2.map((l) => `${l.outPort}>${l.inPort}`));
    const chanIdx = (nm: string): number => {
      const m = /_(FL|FR|RL|RR|AUX\d+)$/.exec(nm);
      const k = m?.[1] ?? nm;
      const map: Record<string, number> = { FL: 0, FR: 1, RL: 2, RR: 3 };
      return map[k] ?? (k.startsWith("AUX") ? Number(k.slice(3)) : 0);
    };
    if (recNode) {
      for (const op of ports2.filter((x) => x.nodeId === fxNode.id && x.direction === "output")) {
        for (const ip of ports2.filter((x) => x.nodeId === recNode.id && x.direction === "input" && chanIdx(x.name) === chanIdx(op.name))) {
          if (!linked.has(`${op.id}>${ip.id}`)) await link(op.id, ip.id).catch(() => {});
        }
      }
    }
    if (playNode) {
      // solo los dos primeros canales de la salida (main L/R)
      const outIns = ports2.filter((x) => x.nodeId === outNode.id && x.direction === "input").sort((a, b) => chanIdx(a.name) - chanIdx(b.name)).slice(0, 2);
      const playOuts = ports2.filter((x) => x.nodeId === playNode.id && x.direction === "output");
      for (const op of playOuts) {
        const want = chanIdx(op.name);
        let ip: (typeof outIns)[number] | undefined = outIns.find((x) => chanIdx(x.name) === want);
        if (!ip) ip = outIns[want];
        if (ip && !linked.has(`${op.id}>${ip.id}`)) await link(op.id, ip.id).catch(() => {});
      }
    }
  } catch { /* el auto-link pudo funcionar igualmente */ }
  const st: FxState = {
    running: true, pid: p.pid, fxNodeId: fxNode.id, fxNodeName: fxNode.name,
    outNodeId: outNode.id, outNodeName: outNode.name, filter, removedLinks: removed, startedAt: Date.now(),
  };
  saveState(st);
  return st;
}

/** desactiva el inserto y restaura los enlaces del preset si restore=true */
export async function fxOff(restore = true): Promise<void> {
  const st = fxState();
  if (!st) return;
  if (st.pid) { try { process.kill(-st.pid, "SIGINT"); } catch { try { process.kill(st.pid, "SIGINT"); } catch { /* ya muerto */ } } }
  rmSync(STATE, { force: true });
  if (restore) {
    const preset = loadPreset("default");
    const nodeKeys = (preset?.channels ?? []).map((c) => (c.hwKey ?? "").split(":")[0]);
    await reconcile(presetLinks(preset ?? { version: 2, name: "default", masterVol: 1, channels: [], links: [] }), nodeKeys).catch(() => null);
  }
}

export async function fxStatus() {
  const st = fxState();
  if (!st) return { running: false };
  let alive = false;
  try { process.kill(st.pid!, 0); alive = true; } catch { alive = false; }
  // comprobar que el stream de salida sigue linkado a la salida física
  let linked = false;
  try {
    const links = await listLinks();
    const ports = await listPorts(st.outNodeId);
    const inIds = new Set(ports.filter((p) => p.direction === "input").map((p) => p.id));
    linked = links.some((l) => inIds.has(l.inPort));
  } catch { /* ignore */ }
  return { ...st, alive, linkedToOut: linked };
}
