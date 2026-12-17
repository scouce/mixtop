// src/tui/panel.ts — TUI de mixtop sobre renderer ANSI propio (Fase 0). Sin blessed.
// Pestañas: 1 Monitor (layout btop-audio + REC/PUNCH/LOOP), 2 Mixer, 3 Matrix, 4 MIDI, 5 Master.
import { Screen } from "./ansi.js";
import { Input, type InputEvent } from "./input.js";
import { C, DEV_COLOR, levelColor, dbToFrac } from "./theme.js";
import { listNodes, listPorts, listLinks, link, unlink, setVolume, setMute, type PwPort } from "../core/pipewire.js";
import { startMeter, getLevel, channelIndexOf } from "../core/meters.js";
import { listMidi, midiConnect, midiDisconnect, type MidiClient } from "../core/midi.js";
import { loadPreset, savePreset, presetLinks, type ChannelModel, type Preset } from "../core/model.js";
import { reconcile } from "../core/reconcile.js";
import { acquireLock, releaseLock } from "../core/lock.js";
import { SyncServer, connectClient, sendInput, sendResize } from "./sync.js";
import { readStats, type SysStats } from "../core/stats.js";
import * as rec from "../core/rec.js";

type Page = "monitor" | "mixer" | "matrix" | "midi" | "master";
const PAGES: [Page, string][] = [["monitor", "1 Monitor"], ["mixer", "2 Mixer"], ["matrix", "3 Matrix"], ["midi", "4 MIDI"], ["master", "5 Master"]];

interface Hit { x: number; y: number; w: number; h: number; kind: string; data?: any; }
interface StripView {
  ch: ChannelModel; x: number; y: number; w: number; h: number;
  level: number; dB: number; faderY: number;
}

let screen: Screen;
let input: Input;
let preset: Preset;
let channels: ChannelModel[] = [];
let ports: PwPort[] = [];
let links: { outPort: number; inPort: number }[] = [];
let midiClients: MidiClient[] = [];
let stats: SysStats | null = null;
let page: Page = (process.env.MIXTOP_PAGE as Page) || "monitor";
let sel = 0;
let strips: StripView[] = [];
let hits: Hit[] = [];
let renaming = -1; let renameBuf = "";
let quit = false;
let lastSave = 0;
let sync: SyncServer | null = null;
function isDyn(c: ChannelModel): boolean { return !!(c as any).dyn || /^in-dyn-|^bus-/.test(c.id); }
function syncBroadcast() { if (sync) sync.broadcastFrame(screen.frame()); }

function dbOf(level: number): number { return 20 * Math.log10(Math.max(level, 1e-4)); }

async function refreshData() {
  try {
    const [nodes, ps, ls, mc, st] = await Promise.all([
      listNodes().catch(() => []), listPorts().catch(() => []), listLinks().catch(() => []),
      listMidi().catch(() => []), readStats().catch(() => null),
    ]);
    ports = ps; links = ls; midiClients = mc; stats = st;
    syncChannels(nodes);
  } catch { /* offline: se reintenta en el siguiente tick */ }
}

function syncChannels(nodes: any[]) {
  const nodeName = new Map<number, string>(nodes.map((n: any) => [n.id, n.name]));
  const inPorts = ports.filter((p) => p.direction === "output" && p.path);
  const used = new Set<number>();
  // 1) canales del preset con hwKey
  for (const ch of channels) {
    if (!ch.hwKey) continue;
    const p = inPorts.find((pp) => pp.path === ch.hwKey && !used.has(pp.id));
    if (p) { used.add(p.id); ch.nodeId = p.nodeId; ch.portId = p.id; ch.hwId = (nodeName.get(p.nodeId) ?? "").split(".").pop() ?? ""; startMeter(p.nodeId, inPorts.filter((pp) => pp.nodeId === p.nodeId).length || 2); }
    else { ch.nodeId = -1; ch.portId = -1; }
  }
  // 2) canales nuevos → fila dinámica
  for (const p of inPorts) {
    if (used.has(p.id)) continue;
    if (channels.some((c) => c.hwKey === p.path)) continue;
    if (/mixtop\.|MIX|FX|loopback/i.test(nodeName.get(p.nodeId) ?? "")) continue; // buses fuera de INS
    const ch: ChannelModel = {
      id: `in-dyn-${p.id}`, hwKey: p.path, name: trunc((nodeName.get(p.nodeId) ?? "?").split(".").pop() ?? "?", 10),
      hwId: "usb", nodeId: p.nodeId, portId: p.id, vol: 1, muted: false, row: 1,
      color: C.cyan, kind: "in",
    };
    channels.push(ch); used.add(p.id); startMeter(p.nodeId);
  }
}

// --- estado derivado para visualización ---
function channelByKey(key?: string) { return channels.find((c) => c.hwKey === key); }
function nodeKeyOf(key?: string) { return (key ?? "").split(":")[0]; }
/** canales que envían señal a un canal out/bus (vía links out→in) */
function sendersOf(target: ChannelModel): string[] {
  if (!target.hwKey) return [];
  const tNode = nodeKeyOf(target.hwKey);
  const out = new Set<string>();
  for (const l of links) {
    const inP = ports.find((pp) => pp.id === l.inPort);
    if (!inP?.path) continue;
    if (nodeKeyOf(inP.path) === tNode || inP.path === target.hwKey) {
      const outP = ports.find((pp) => pp.id === l.outPort);
      const ch = channelByKey(outP?.path);
      out.add(ch?.name ?? outP?.path?.split(":")[1] ?? "?");
    }
  }
  return [...out];
}
/** estado de un bus: nº de entradas, plugin activo, grabándose */
function busState(bus: ChannelModel) {
  const node = nodeKeyOf(bus.hwKey);
  const inputs = links.filter((l) => {
    const inP = ports.find((pp) => pp.id === l.inPort);
    return inP?.path && nodeKeyOf(inP.path) === `${node}.in`;
  }).length;
  const recSt = rec.recState();
  const outNodeId = ports.find((pp) => pp.path === bus.hwKey)?.nodeId;
  const recording = !!recSt?.running && !!recSt.sources.some((s2: any) => s2.nodeId === outNodeId);
  return { inputs, recording, plugin: false }; // plugin: se activará con filter-chain (Fase 1)
}

function trunc(s: string, n: number) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

function saveSoon() {
  const now = Date.now();
  if (now - lastSave > 300) { lastSave = now; try { savePreset({ ...preset, channels: preset.channels.filter((c) => !isDyn(c)) }, preset.name); } catch { /* best-effort */ } }
}

// ---------- dibujo ----------

function drawHeader(s: Screen) {
  s.put(1, 0, " MIXTOP ", { fg: C.amber, bold: true });
  s.put(10, 0, ` v0.2 · ${stats ? `${stats.rate / 1000} kHz` : "offline"} · ${stats ? stats.latencyMs.toFixed(1) + " ms" : ""} `, { fg: C.dim });
  const st = rec.recState();
  const bx = s.w - 34;
  if (stats) {
    const x0 = 34;
    const maxW = Math.max(10, bx - x0 - 1);
    let t = `CPU ${stats.cpuPct.toFixed(0)}%  xruns ${stats.xruns}  RAM ${(stats.memUsedMb / 1024).toFixed(2)}G  disk ${stats.diskFreeGb.toFixed(0)}G  net ${stats.netRxKb.toFixed(0)}/${stats.netTxKb.toFixed(0)}kb/s`;
    s.put(x0, 0, t.length > maxW ? t.slice(0, maxW - 1) + "…" : t, { fg: C.dim });
  }
  const btn = (x: number, label: string, active: boolean, blink: boolean) => {
    const on = active && (!blink || (Date.now() % 1000 < 500));
    s.put(x, 0, ` ${label} `, on ? { fg: "#000000", bg: C.red, bold: true } : { fg: active ? C.red : C.dim, bg: C.panel });
    hits.push({ x, y: 0, w: label.length + 2, h: 1, kind: "recbtn", data: label });
  };
  btn(bx, "REC", !!st?.running, true);
  btn(bx + 6, "PIN", st?.mode === "punch" && st.punchInSec !== undefined, false);
  btn(bx + 11, "POUT", st?.mode === "punch" && st.punchOutSec !== undefined, false);
  btn(bx + 17, "LOOP", st?.mode === "loop", false);
  if (st?.running) s.put(bx + 23, 0, ` ${fmtTime((Date.now() - st.startedAt) / 1000)} `, { fg: C.red, bold: true });
  s.put(0, 1, "─".repeat(s.w), { fg: C.line });
}

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function drawMeter(s: Screen, x: number, y: number, w: number, level: number) {
  const db = dbOf(level);
  const frac = dbToFrac(db);
  const label = `${db > -99 ? db.toFixed(0) : "-∞"}`;
  const mw = Math.max(4, w - label.length - 1); // medidor deja sitio al dB dentro
  const fill = Math.round(frac * mw);
  const col = levelColor(db);
  s.put(x, y, "░".repeat(mw), { fg: "#1a1f2b" });
  if (fill > 0) s.put(x, y, "█".repeat(fill), { fg: col });
  s.put(x + mw + 1, y, label, { fg: C.dim });
  return db;
}

function drawStrip(s: Screen, ch: ChannelModel, x: number, y: number, w: number, h: number, withFader: boolean): StripView {
  const selHere = strips.length === sel || renaming >= 0;
  s.box(x, y, w, h, { fg: C.line }, undefined);
  if (selHere && strips.length === sel) s.box(x, y, w, h, { fg: C.lineHi });
  const dot = ch.kind === "mix" ? C.violet : ch.kind === "fx" ? C.cyan : ch.color;
  s.put(x + 1, y, "●", { fg: dot });
  s.put(x + 3, y, trunc(ch.name, w - 4), { fg: selHere && strips.length === sel ? C.txt : C.dim, bold: strips.length === sel });
  // badges derecha: R=armada rec, estado bus, senders en out
  if ((ch as any).recArm) s.put(x + w - 6, y, "●R", { fg: C.red, bold: true });
  if (ch.kind === "mix" || ch.kind === "fx") {
    const bs = busState(ch);
    const txt = bs.recording ? "●REC" : bs.inputs > 0 ? `${bs.inputs}in` : "vacío";
    s.put(x + w - 6, y, txt, { fg: bs.recording ? C.red : bs.inputs > 0 ? C.green : C.dim, bold: bs.recording });
  }

  let level = ch.nodeId > 0 ? getLevel(ch.nodeId, channelIndexOf(ch.hwKey ?? "")) : 0;
  if (ch.kind === "out" && ch.nodeId > 0) startMeter(ch.nodeId, ports.filter((pp) => pp.nodeId === ch.nodeId && pp.direction === "input").length || 2); // monitor del sink = lo que sale por ahí
  const db = drawMeter(s, x + 1, y + 1, w - 5, level);
  if (ch.kind === "out") {
    const sd = sendersOf(ch);
    if (sd.length) s.put(x + 1, y + 2, ("← " + sd.map((n) => trunc(n, 9)).join(",")).slice(0, w - 6), { fg: C.cyan });
    else s.put(x + 1, y + 2, ch.muted ? " MUTE " : ` ${Math.round(ch.vol * 100)}% `, { fg: ch.muted ? C.red : C.dim });
  } else {
    s.put(x + 1, y + 2, ch.muted ? " MUTE " : ` ${Math.round(ch.vol * 100)}% `, { fg: ch.muted ? C.red : C.dim });
  }
  if (ch.nodeId < 0) s.put(x + w - 6, y + 2, "off", { fg: C.dim });
  let faderY = 0;
  if (withFader) {
    const fx = x + w - 4, fy = y + 1, fh = h - 2;
    s.put(fx, fy, "│".repeat(1), { fg: C.line });
    for (let i = 0; i < fh; i++) s.put(fx, fy + i, "┃", { fg: C.line });
    faderY = fy + Math.round((1 - ch.vol) * (fh - 1));
    s.put(fx - 1, faderY, "▓", { fg: C.amber, bold: true });
    s.put(fx + 1, faderY, "▓", { fg: C.amber, bold: true });
    hits.push({ x: fx - 1, y: fy, w: 3, h: fh, kind: "fader", data: ch });
  }
  hits.push({ x, y, w, h, kind: "strip", data: ch });
  return { ch, x, y, w, h, level, dB: db, faderY };
}

function drawTabs(s: Screen) {
  const y = s.h - 2;
  s.put(0, y, "─".repeat(s.w), { fg: C.line });
  let x = 1;
  for (const [p, label] of PAGES) {
    s.put(x, y + 1, ` ${label} `, page === p ? { fg: C.amber, bg: C.panel2, bold: true } : { fg: C.dim });
    x += label.length + 3;
  }
}

function drawFooter(s: Screen) {
  const y = s.h - 1;
  if (renaming >= 0) {
    s.put(0, y, ` renombrar [enter] confirmar: ${renameBuf}_`, { fg: C.amber });
  } else {
    const r = rec.recState();
    const ft = " [q] salir  [1-5] pestaña  [tab] sig  [↑↓←→] sel  [m] mute  [+/-] vol  [a] arm-rec  [R] rec  [P] punch-in  [O] punch-out  [L] loop  [r] renombrar";
    s.put(0, y, s.w < 100 ? ft.slice(0, s.w - 1) : ft, { fg: C.dim });
    s.put(s.w - 40, y, r ? `● REC ${fmtTime((Date.now() - r.startedAt) / 1000)} ${r.sources}src` : "preset: " + preset.name, { fg: r ? C.red : C.dim });
  }
}

function drawMonitor(s: Screen) {
  drawHeader(s);
  const top = 2, bot = s.h - 3;
  const colW = Math.floor((s.w - 3) / 2);
  const lx = 1, rx = 2 + colW;
  // panel INS
  const insH = Math.floor((bot - top) * 0.55);
  s.box(lx, top, colW, insH, { fg: C.line });
  s.put(lx + 1, top, `◢ INS `, { fg: C.dim, bold: true });
  s.put(lx + colW - 12, top, `cpu ${stats ? stats.cpuPct.toFixed(0) : "-"}%`, { fg: C.cyan });
  const ins = channels.filter((c) => c.kind === "in");
  const sh = Math.min(4, insH - 2);
  strips = [];
  ins.forEach((ch, i) => {
    const y = top + 1 + i * (sh + 0);
    if (y + sh > top + insH - 1) return;
    strips.push(drawStrip(s, ch, lx + 1, y, colW - 2, sh, true));
  });
  // panel BUSES (+ estado REC en zona disco)
  const by = top + insH + 1, bh = bot - by;
  s.box(lx, by, colW, bh, { fg: C.line });
  s.put(lx + 1, by, `◢ BUSES `, { fg: C.dim, bold: true });
  const rst = rec.recState();
  s.put(lx + colW - 30, by, rst ? `● REC ${fmtTime((Date.now() - rst.startedAt) / 1000)} ${rst.sources}src` : "idle", { fg: rst ? C.red : C.dim });
  const buses = channels.filter((c) => c.kind === "mix" || c.kind === "fx");
  buses.forEach((ch, i) => {
    const y = by + 1 + i * (sh + 0);
    if (y + sh > by + bh - 1) return;
    strips.push(drawStrip(s, ch, lx + 1, y, colW - 2, sh, true));
  });
  // panel OUTS (columna derecha arriba)
  const outs = channels.filter((c) => c.kind === "out");
  const outH = Math.floor((bot - top) * 0.55);
  s.box(rx, top, colW, outH, { fg: C.line });
  s.put(rx + 1, top, `◢ OUTS `, { fg: C.dim, bold: true });
  s.put(rx + colW - 14, top, `net ${stats ? stats.netRxKb.toFixed(0) : "-"}kb/s`, { fg: C.cyan });
  outs.forEach((ch, i) => {
    const y = top + 1 + i * (sh + 0);
    if (y + sh > top + outH - 1) return;
    strips.push(drawStrip(s, ch, rx + 1, y, colW - 2, sh, true));
  });
  // panel PROCS/PLUGINS/MIDI
  const py = top + outH + 1, ph = bot - py;
  s.box(rx, py, colW, ph, { fg: C.line });
  s.put(rx + 1, py, `◢ PROCS / PLUGINS / MIDI`, { fg: C.dim, bold: true });
  let yy = py + 1;
  for (const p of (stats?.procs ?? []).slice(0, Math.max(0, ph - 5))) {
    s.put(rx + 1, yy, `${trunc(p.name, 26).padEnd(26)} ${p.cpuPct.toFixed(1).padStart(5)}% ${p.rt ? "RT" : "  "}`, { fg: p.rt ? C.green : C.dim });
    yy++;
  }
  s.put(rx + 1, yy, "MIDI:", { fg: C.dim, bold: true }); yy++;
  for (const m of midiClients.filter((c) => !/pipewire|through|system/i.test(c.name)).slice(0, Math.max(0, ph - 1 - (yy - py)))) {
    s.put(rx + 1, yy, `♪ ${trunc(m.name, 30)}`, { fg: "#c084fc" });
    yy++;
  }
  drawTabs(s); drawFooter(s);
}

function drawMixer(s: Screen) {
  drawHeader(s);
  const rows: [string, ChannelModel[]][] = [
    ["INS", channels.filter((c) => c.kind === "in")],
    ["BUSES", channels.filter((c) => c.kind === "mix" || c.kind === "fx")],
    ["OUTS", channels.filter((c) => c.kind === "out")],
  ];
  strips = [];
  const top = 2, bot = s.h - 3;
  const rowH = Math.max(6, Math.floor((bot - top) / rows.length) - 1);
  let y = top;
  for (const [label, chs] of rows) {
    s.put(1, y, `◢ ${label}`, { fg: C.dim, bold: true });
    const sw = Math.max(12, Math.floor((s.w - 2) / Math.max(1, chs.length)) - 1);
    chs.forEach((ch, i) => {
      strips.push(drawStrip(s, ch, 1 + i * (sw + 1), y + 1, sw, rowH - 1, true));
    });
    y += rowH;
  }
  // MASTER abajo
  const my = bot - 5;
  s.box(1, my, s.w - 2, 5, { fg: C.red });
  s.put(2, my, "◢ MASTER", { fg: C.red, bold: true });
  strips.push(drawStrip(s, { id: "master", name: "MASTER", hwId: "", nodeId: -1, portId: -1, vol: preset.masterVol, muted: false, row: 0, color: C.red, kind: "master" } as ChannelModel, 12, my + 1, s.w - 16, 4, true));
  drawTabs(s); drawFooter(s);
}

function drawMatrix(s: Screen) {
  drawHeader(s);
  const ins = channels.filter((c) => c.kind === "in" && c.portId > 0);
  const outs = channels.filter((c) => (c.kind === "out" || c.kind === "mix" || c.kind === "fx"));
  const top = 3, lx = 14;
  s.put(lx, top - 1, "OUTS →", { fg: C.dim });
  outs.forEach((o, j) => s.put(lx + j * 8, top - 1, trunc(o.name, 7).padEnd(7), { fg: C.dim }));
  const linked = new Set(links.map((l) => `${l.outPort}>${l.inPort}`));
  ins.forEach((ch, i) => {
    const y = top + i;
    s.put(1, y, trunc(ch.name, 11).padEnd(11), { fg: C.txt });
    outs.forEach((o, j) => {
      const x = lx + j * 8;
      // ¿hay link entre el port out de ch y el port in de o?
      const isLinked = o.portId > 0 && ch.portId > 0 && linked.has(`${ch.portId}>${o.portId}`);
      s.put(x, y, isLinked ? "●" : "○", { fg: isLinked ? C.green : C.line });
      hits.push({ x, y, w: 1, h: 1, kind: "matrix", data: [ch, o] });
    });
  });
  s.put(1, s.h - 4, "click en celda = conectar/desconectar (pw-link)", { fg: C.dim });
  drawTabs(s); drawFooter(s);
}

function drawMidi(s: Screen) {
  drawHeader(s);
  s.put(1, 2, "Clientes MIDI (click = conectar/desconectar a PipeWire)", { fg: C.dim });
  const real = midiClients.filter((c) => !/pipewire|through|system|timer|announce/i.test(c.name));
  real.forEach((c, i) => {
    const y = 4 + i;
    const pw = midiClients.find((m) => /pipewire/i.test(m.name));
    const connected = pw ? c.connectedTo.some((t) => t.startsWith(`${pw.id}:`)) : false;
    s.put(2, y, `${connected ? "●" : "○"} ♪ ${c.name} (${c.id})`, { fg: "#c084fc" });
    hits.push({ x: 2, y, w: 40, h: 1, kind: "midi", data: [c, pw] });
  });
  drawTabs(s); drawFooter(s);
}

function drawMaster(s: Screen) {
  drawHeader(s);
  strips = [];
  const w = Math.min(30, s.w - 10), x = Math.floor(s.w / 2 - w / 2), y = 3, h = s.h - 7;
  strips.push(drawStrip(s, { id: "master", name: "MASTER", hwId: "", nodeId: -1, portId: -1, vol: preset.masterVol, muted: false, row: 0, color: C.red, kind: "master" } as ChannelModel, x, y, w, h, true));
  drawTabs(s); drawFooter(s);
}

// ---------- entrada ----------

function onKey(k: { name: string; seq: string }) {
  const n = k.name;
  if (renaming >= 0) {
    if (n === "return") { const ch = channels[sel] ?? strips[sel]?.ch; if (ch && renameBuf) { ch.name = renameBuf; saveSoon(); } renaming = -1; }
    else if (n === "escape") renaming = -1;
    else if (n === "backspace") renameBuf = renameBuf.slice(0, -1);
    else if (k.seq && k.seq.length === 1 && k.seq >= " ") renameBuf += k.seq;
    return;
  }
  if (n === "q") { quit = true; return; }
  if (n === "tab") { const i = PAGES.findIndex(([p]) => p === page); page = PAGES[(i + 1) % PAGES.length][0]; return; }
  const num = Number(n);
  if (num >= 1 && num <= PAGES.length) { page = PAGES[num - 1][0]; return; }
  const ch = strips[sel]?.ch;
  if (n === "up") sel = Math.max(0, sel - 1);
  else if (n === "down") sel = Math.min(strips.length - 1, sel + 1);
  else if (n === "left") sel = Math.max(0, sel - 1);
  else if (n === "right") sel = Math.min(strips.length - 1, sel + 1);
  else if ((n === "m") && ch) { ch.muted = !ch.muted; if (ch.nodeId > 0) setMute(ch.nodeId, ch.muted).catch(() => {}); saveSoon(); }
  else if ((n === "+" || n === "=") && ch) { ch.vol = Math.min(1, ch.vol + 0.05); if (ch.nodeId > 0) setVolume(ch.nodeId, ch.vol).catch(() => {}); saveSoon(); }
  else if (n === "-" && ch) { ch.vol = Math.max(0, ch.vol - 0.05); if (ch.nodeId > 0) setVolume(ch.nodeId, ch.vol).catch(() => {}); saveSoon(); }
  else if (n === "r") { renaming = sel; renameBuf = ch?.name ?? ""; }
  else if (n === "a" && ch && ch.kind === "in") { (ch as any).recArm = !(ch as any).recArm; saveSoon(); }
  else if (n === "r" || n === "R") {}
  if (n === "R") toggleRec();
  else if (n === "p") doPunchIn();
  else if (n === "o") doPunchOut();
  else if (n === "l") doLoop();
}

function chIndexOf(hwKey?: string): number {
  const pn = (hwKey ?? "").split(":")[1] ?? "";
  const m = /capture_AUX(\d+)/.exec(pn); if (m) return Number(m[1]);
  const map: Record<string, number> = { FL: 0, FR: 1, RL: 2, RR: 3, C: 4, LFE: 5 };
  return map[pn.replace("capture_", "")] ?? 0;
}
function srcNodesOf(chs: ChannelModel[]) {
  const m = new Map<number, { key: string; channels: number[] }>();
  for (const c of chs) {
    if (c.nodeId <= 0) continue;
    if (!m.has(c.nodeId)) m.set(c.nodeId, { key: c.hwKey?.split(":")[0] ?? c.id, channels: [] });
    m.get(c.nodeId)!.channels.push(chIndexOf(c.hwKey));
  }
  return [...m].map(([nodeId, s]) => ({ key: s.key, nodeId, channels: s.channels }));
}
function toggleRec() {
  const st = rec.recState();
  if (st?.running) { void rec.recStop(); return; }
  rec.recStart(srcNodesOf(channels.filter((c) => c.kind === "in" && (c as any).recArm !== false)));
}
function doPunchIn() { rec.recPunchIn(); }
function doPunchOut() { rec.recPunchOut(); }
function doLoop() { const st = rec.recState(); if (st?.running) rec.recLoop(10); else rec.recStart(srcNodesOf(channels.filter((c) => c.kind === "in")), "loop"); }

async function onMouse(m: { btn: number; x: number; y: number; type: string }) {
  const hit = hits.find((h) => m.x - 1 >= h.x && m.x - 1 < h.x + h.w && m.y - 1 >= h.y && m.y - 1 < h.y + h.h);
  if (m.type === "press" && hit) {
    if (hit.kind === "strip") { const i = strips.findIndex((s) => s.ch === hit.data); if (i >= 0) sel = i; }
    else if (hit.kind === "fader") { const ch: ChannelModel = hit.data; setVolFromY(ch, hit, m.y - 1); (hit.data as any)._dragging = true; }
    else if (hit.kind === "matrix") { const [a, b] = hit.data as [ChannelModel, ChannelModel]; await toggleLink(a, b); }
    else if (hit.kind === "midi") { const [c, pw] = hit.data as [MidiClient, MidiClient | undefined]; if (pw && c.ports[0] !== undefined) { const conn = c.connectedTo.some((t) => t.startsWith(`${pw.id}:`)); try { conn ? await midiDisconnect(c.id, c.ports[0], pw.id, 0) : await midiConnect(c.id, c.ports[0], pw.id, 0); } catch { /* offline */ } } }
    else if (hit.kind === "recbtn") { const b = hit.data as string; if (b === "REC") toggleRec(); else if (b === "PIN") doPunchIn(); else if (b === "POUT") doPunchOut(); else if (b === "LOOP") doLoop(); }
  } else if (m.type === "drag" && hit?.kind === "fader") {
    setVolFromY(hit.data as ChannelModel, hit, m.y - 1);
  }
}

function setVolFromY(ch: ChannelModel, hit: Hit, y: number) {
  const fy = hit.y, fh = hit.h;
  const vol = Math.max(0, Math.min(1, 1 - (y - fy) / (fh - 1)));
  ch.vol = vol;
  if (ch.kind === "master") preset.masterVol = vol; else if (ch.nodeId > 0) setVolume(ch.nodeId, vol).catch(() => {});
  saveSoon();
}

async function toggleLink(a: ChannelModel, b: ChannelModel) {
  if (a.portId < 0 || b.portId < 0) return;
  const key = `${a.portId}>${b.portId}`;
  const linked = new Set(links.map((l) => `${l.outPort}>${l.inPort}`));
  try {
    if (linked.has(key)) await unlink(a.portId, b.portId);
    else await link(a.portId, b.portId);
  } catch { /* offline */ }
  // persistir en preset v2
  const ls = presetLinks(preset).filter(([o, i]) => !(o === a.hwKey && i === b.hwKey));
  if (!linked.has(key)) ls.push([a.hwKey ?? "", b.hwKey ?? ""]);
  preset.links = ls;
  saveSoon();
  await refreshData();
}

// ---------- arranque ----------

/** segunda instancia (p.ej. por SSH): se sincroniza con la primera vía socket unix */
async function startClient(): Promise<void> {
  const out = process.stdout;
  const sock = connectClient((f) => out.write(f));
  if (!sock) { console.error("otra instancia de mixtop TUI ya está corriendo (sin socket de sincronización)"); process.exit(1); }
  out.write("\x1b[?1049h\x1b[?25l\x1b[?1002h\x1b[?1006h"); // pantalla alt + ratón local
  const inp = new Input(process.stdin, (e) => sendInput(sock, e));
  sendResize(sock, out.columns || 80, out.rows || 24);
  out.on("resize", () => sendResize(sock, out.columns || 80, out.rows || 24));
  process.on("exit", () => { out.write("\x1b[?1002l\x1b[?1006l\x1b[0m\x1b[?25h\x1b[?1049l"); inp.destroy(); sock.destroy(); });
  process.stderr.write("mixtop: cliente sincronizado con la instancia de tty1 (q también cierra aquí)\n");
  while (true) await new Promise((r) => setTimeout(r, 1000));
}

export async function startPanel(): Promise<void> {
  if (!acquireLock()) { await startClient(); return; }
  preset = loadPreset("default") ?? { version: 2, name: "default", masterVol: 1, channels: [], links: [] };
  preset.links = presetLinks(preset);
  channels = preset.channels;
  // canales out/buses si el preset no los trae (se crean al vuelo)
  screen = new Screen(process.stdout, () => { hits = []; render(); });
  input = new Input(process.stdin, (e) => { hits = []; if (e.kind === "key") onKey(e.key); else onMouse(e.mouse); });
  // servidor de sincronización: los clientes (otra instancia por SSH) ven y controlan esta
  const localSize = () => ({ w: process.stdout.columns || 80, h: process.stdout.rows || 24 });
  sync = new SyncServer(
    (ev) => { hits = []; if (ev?.kind === "key") onKey(ev.key); else if (ev?.kind === "mouse") onMouse(ev.mouse); },
    (w, h) => { if (w > 20 && h > 5) { screen.resize(w, h); render(); } },
    (n) => { if (n === 0) { const s0 = localSize(); screen.resize(s0.w, s0.h); render(); } } // último cliente fuera: volver al tamaño del tty local
  );
  process.on("exit", () => { screen?.destroy(); input?.destroy(); sync?.close(); releaseLock(); try { savePreset({ ...preset, channels: preset.channels.filter((c) => !isDyn(c)) }, preset.name); } catch { /* noop */ } });

  await refreshData();
  // buses/out como canales si faltan
  ensureBusOutChannels();
  // reconciliador: aplica links del preset una vez y cada 5 s
  // OJO: solo nodos HARDWARE/BUS reales; los streams dinamicos (pw-record/pw-play) NUNCA,
  // o el reconciliador mata cada 5s los links de medidores, ring y grabaciones
  const nodeKeys = () => [...new Set(channels.filter((c) => !isDyn(c)).map((c) => (c.hwKey ?? "").split(":")[0]))].filter((k) => k && !/^(pw-record|pw-play|pw-cat)$/.test(k));
  reconcile(presetLinks(preset), nodeKeys()).catch(() => {});
  setInterval(() => reconcile(presetLinks(preset), nodeKeys()).catch(() => {}), 5000);
  setInterval(refreshData, 1000);
  setInterval(() => { if (!quit) render(); }, 250);

  render();
  while (!quit) await new Promise((r) => setTimeout(r, 100));
  screen.destroy(); input.destroy(); sync?.close(); releaseLock();
  savePreset({ ...preset, channels: preset.channels.filter((c) => !isDyn(c)) }, preset.name);
}

function ensureBusOutChannels() {
  const nodeNames = new Set<string>();
  // crear canales out para sinks reales (no buses) y buses desde nodos mixtop.*
  for (const p of ports) {
    const nn = p.path?.split(":")[0] ?? "";
    if (/mixtop\.(MIX|FX)/i.test(nn)) nodeNames.add(nn);
  }
  for (const n of nodeNames) {
    const base = n.replace(/^alsa_(input|output)\./, "");
    const kind = /MIX/i.test(n) ? "mix" : "fx";
    if (!channels.some((c) => c.hwKey === `${n}:playback_FL` || c.hwKey === `${n}:input_FL`)) {
      channels.push({ id: `bus-${base}`, hwKey: `${n}:playback_FL`, name: base.split(".").pop() ?? base, hwId: "bus", nodeId: -1, portId: -1, vol: 1, muted: false, row: 0, color: kind === "mix" ? C.violet : C.cyan, kind, dyn: true } as any);
    }
  }
  // outs: sinks físicos (alsa_output) que no sean buses
  for (const p of ports.filter((pp) => pp.direction === "input" && pp.path && /alsa_output/.test(pp.path))) {
    const nn = (p.path ?? "").split(":")[0];
    if (/mixtop/i.test(nn)) continue;
    if (!channels.some((c) => c.kind === "out" && (c.hwKey === `${nn}:playback_FL` || c.hwKey?.startsWith(nn)))) {
      const short = nn.replace("alsa_output.", "").split("-").slice(0, 2).join("-");
      const color = /usb-ZOOM/i.test(nn) ? C.gray : /hdmi/i.test(nn) ? C.green : /iec958|spdif/i.test(nn) ? C.orange : C.pink;
      channels.push({ id: `out-${short}`, hwKey: `${nn}:playback_FL`, name: trunc(short, 12), hwId: "out", nodeId: p.nodeId, portId: p.id, vol: 1, muted: false, row: 0, color, kind: "out", dyn: true } as any);
    }
  }
  // enlazar nodeId/portId de buses y outs con los puertos actuales
  for (const ch of channels) {
    if (ch.kind === "out" || ch.kind === "mix" || ch.kind === "fx") {
      const p = ports.find((pp) => pp.path === ch.hwKey) ?? ports.find((pp) => pp.path?.startsWith(ch.hwKey?.split(":")[0] ?? "\0") && pp.direction === (ch.kind === "out" ? "input" : "output"));
      if (p) { ch.nodeId = p.nodeId; ch.portId = p.id; if (ch.kind !== "out") startMeter(p.nodeId, ports.filter((pp) => pp.nodeId === p.nodeId && pp.direction === "output").length || 2); }
    }
  }
}

function render() {
  hits = [];
  const before = strips.length;
  screen.clear();
  if (page === "monitor") drawMonitor(screen);
  else if (page === "mixer") drawMixer(screen);
  else if (page === "matrix") drawMatrix(screen);
  else if (page === "midi") drawMidi(screen);
  else drawMaster(screen);
  screen.render();
  syncBroadcast();
  if (strips.length && sel >= strips.length) sel = strips.length - 1;
  if (before !== strips.length) sel = Math.min(sel, strips.length - 1);
}
