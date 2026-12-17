#!/usr/bin/env node
import { listNodes, listPorts, link, unlink, setVolume, setMute } from "./core/pipewire.js";
import { ensureExtraNodes } from "./core/extra-nodes.js";
import { ensureBuses } from "./core/buses.js";
import { startSine, startPinkNoise, startAuxStream, stopAllTests } from "./core/testgen.js";
import { listPresets, loadPreset, savePreset } from "./core/model.js";
import { maybeRelay } from "./remote.js";

// flags globales: --preset <nombre> | -p <nombre> | -r/--rec (grabar con el preset)
const argv = process.argv.slice(2);
let PRESET_NAME = "default";
let FLAG_REC = false;
const rest: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--preset" || a === "-p") { PRESET_NAME = argv[++i] ?? "default"; }
  else if (a === "-r" || a === "--rec") { FLAG_REC = true; }
  else rest.push(a);
}
const cmd = rest[0];
const args = rest.slice(1);

async function main() {
  if (FLAG_REC && (cmd === undefined || cmd === "rec")) {
    const { recStart, recStatus } = await import("./core/rec.js");
    const ps = await listPorts().catch(() => []);
    const { loadPreset } = await import("./core/model.js");
    const preset = loadPreset(PRESET_NAME);
    const byNode = new Map();
    for (const c of preset?.channels ?? []) {
      if (!["in","mix","fx"].includes(c.kind) || !(c as any).recArm) continue;
      const pp = ps.find((p2) => p2.path === c.hwKey);
      if (!pp) continue;
      const nodeKey = (c.hwKey ?? "").split(":")[0];
      const pn = pp.name; const m = /AUX(\d+)/.exec(pn); const idx = m ? Number(m[1]) : {FL:0,FR:1,RL:2,RR:3,C:4,LFE:5}[pn.replace(/.*_/,"")] ?? 0;
      if (!byNode.has(pp.nodeId)) byNode.set(pp.nodeId, { key: nodeKey, channels: [] });
      byNode.get(pp.nodeId).channels.push(idx);
    }
    recStart([...byNode].map(([nodeId, s2]) => ({ key: s2.key, nodeId, channels: s2.channels })));
    console.log("grabando (preset " + PRESET_NAME + "):", JSON.stringify(recStatus().sources?.map((s2: any) => s2.channels.length)));
    return;
  }
  ensureExtraNodes();
  await ensureBuses();
  switch (cmd) {
    case "status": {
      try {
        const { readStats } = await import("./core/stats.js");
        const st = await readStats();
        console.log(`graph: ${st.rate} Hz · quantum ${st.quantum} (${st.latencyMs.toFixed(1)} ms) · xruns ${st.xruns}`);
      } catch { /* stats no disponibles */ }
      const nodes = await listNodes();
      for (const n of nodes) {
        const kind =
          n.mediaClass.includes("Sink") ? "SINK  " :
          n.mediaClass.includes("Source") ? "SOURCE" :
          n.mediaClass.includes("Stream") ? "STREAM" : "node  ";
        console.log(`${String(n.id).padStart(4)} ${kind} ${n.description || n.name}`);
      }
      break;
    }
    case "ports": {
      const nodeId = args[0] ? Number(args[0]) : undefined;
      const ports = await listPorts(nodeId);
      for (const p of ports) {
        console.log(`${String(p.id).padStart(4)} node=${p.nodeId} ${p.direction.padEnd(6)} ${p.name} ${p.channel ?? ""}`);
      }
      break;
    }
    case "route": {
      // mixtop route <outPortId> <inPortId>
      const [a, b] = args.map(Number);
      if (!a || !b) { console.error("uso: mixtop route <outPort> <inPort>"); process.exit(1); }
      await link(a, b);
      console.log(`linked ${a} -> ${b}`);
      break;
    }
    case "unroute": {
      const [a, b] = args.map(Number);
      await unlink(a, b);
      console.log(`unlinked ${a} -> ${b}`);
      break;
    }
    case "vol": {
      const [node, v] = [Number(args[0]), Number(args[1])];
      await setVolume(node, v);
      console.log(`node ${node} vol=${v}`);
      break;
    }
    case "mute": {
      const [node, m] = [Number(args[0]), args[1] === "1"];
      await setMute(node, m);
      console.log(`node ${node} mute=${m}`);
      break;
    }
    case "test": {
      // mixtop test sine [freq] [targetNode] | noise [targetNode] | stop
      const what = args[0];
      if (what === "stop") { console.log(`detenidos ${stopAllTests()} procesos`); break; }
      const target = args[args.length - 1]?.match(/^\d+$/) ? Number(args[args.length - 1]) : undefined;
      if (what === "sine") { startSine(Number(args[1]) || 440, target); console.log(`seno ${args[1] || 440} Hz → ${target ?? "sink por defecto"}`); }
      else if (what === "noise") { startPinkNoise(target); console.log(`ruido rosa → ${target ?? "sink por defecto"}`); }
      else console.error("uso: mixtop test sine [freq] [nodo] | noise [nodo] | stop");
      break;
    }
    case "aux": {
      // mixtop aux <url-o-fichero>  → stream web/archivo como entrada AUX
      if (!args[0]) { console.error("uso: mixtop aux <url|fichero>"); process.exit(1); }
      startAuxStream(args[0]);
      console.log(`aux streaming: ${args[0]} (aparecerá como strip AUX en el mixer)`);
      break;
    }
    case "preset": {
      const sub = args[0];
      if (sub === "list") { console.log(listPresets().join("\n") || "(ninguno)"); break; }
      if (sub === "load") { const p = loadPreset(args[1] || PRESET_NAME); console.log(p ? `cargado ${p.name} (${p.channels.length} canales)` : "no existe"); break; }
      if (sub === "save") { savePreset({ version: 2, name: args[1] || PRESET_NAME, masterVol: 1, channels: [], links: [] }, args[1] || PRESET_NAME); console.log(`guardado ${args[1] || "default"}.json`); break; }
      console.error("uso: mixtop preset list|load [nombre]|save [nombre]");
      break;
    }
    case "rec": {
      const { recStart, recStop, recStatus, recPunchIn, recPunchOut, recLoop, recList } = await import("./core/rec.js");
      const { listPorts, listNodes } = await import("./core/pipewire.js");
      const sub = args[0] ?? "status";
      if (sub === "start" || sub === "loop") {
        const mode = sub === "loop" ? "loop" : "rec";
        const ps = await listPorts().catch(() => []);
        const { loadPreset } = await import("./core/model.js");
        const preset = loadPreset(PRESET_NAME);
        const wanted = args.slice(1).filter((a, i, arr) => !a.startsWith("-") && arr[i - 1] !== "--bits");
        const bi = args.indexOf("--bits");
        const bits = (bi >= 0 ? Number(args[bi + 1]) : 24) as 16 | 24 | 32;
        const chIdx = (portName: string) => {
          const m = /_AUX(\d+)|capture_AUX(\d+)/.exec(portName);
          if (m) return Number(m[1] ?? m[2]);
          const m2 = /output_(FL|FR|RL|RR|C|LFE|AUX\d+)/.exec(portName);
          if (m2) { const map: Record<string, number> = { FL: 0, FR: 1, RL: 2, RR: 3, C: 4, LFE: 5 }; const k = m2[1]; return k.startsWith("AUX") ? Number(k.slice(3)) : (map[k] ?? 0); }
          const map: Record<string, number> = { FL: 0, FR: 1, RL: 2, RR: 3, C: 4, LFE: 5 };
          return map[portName.replace("capture_", "").replace("output_", "")] ?? 0;
        };
        // canales del preset kind in/mix/fx: armados por defecto (recArm) o los ids pedidos
        const byNode = new Map<number, { key: string; channels: number[] }>();
        for (const c of preset?.channels ?? []) {
          if (!["in", "mix", "fx"].includes(c.kind)) continue;
          if (wanted.length ? !wanted.includes(c.id) : !(c as any).recArm) continue;
          const pp = ps.find((p2) => p2.path === c.hwKey);
          if (!pp) continue;
          const nodeKey = (c.hwKey ?? "").split(":")[0];
          if (!byNode.has(pp.nodeId)) byNode.set(pp.nodeId, { key: nodeKey, channels: [] });
          byNode.get(pp.nodeId)!.channels.push(chIdx(pp.name));
        }
        const nCh = [...byNode.values()].reduce((a, s) => a + s.channels.length, 0);
        recStart([...byNode].map(([nodeId, s]) => ({ key: s.key, nodeId, channels: s.channels })), mode, bits);
        console.log(`grabando ${nCh} canales armados (${byNode.size} fuentes) en modo ${mode}, ${bits} bits — mixtop rec stop para parar`);
      } else if (sub === "stop") { const f = await recStop(); console.log(f ? `guardado ${f}` : "no había grabación activa"); }
      else if (sub === "punch-in") { console.log(`punch-in a ${recPunchIn().toFixed(1)}s`); }
      else if (sub === "punch-out") { console.log(`punch-out a ${recPunchOut().toFixed(1)}s`); }
      else if (sub === "loop") { recLoop(Number(args[1] ?? 10)); console.log(`loop ${args[1] ?? 10}s`); }
      else if (sub === "list") { console.log(recList().join("\n") || "(sin grabaciones)"); }
      else { console.log(JSON.stringify(recStatus(), null, 2)); }
      break;
    }
    case "apply": {
      const { loadPreset, presetLinks } = await import("./core/model.js");
      const { reconcile } = await import("./core/reconcile.js");
      const p = loadPreset(PRESET_NAME);
      const nodeKeys = (p?.channels ?? []).map((c) => (c.hwKey ?? "").split(":")[0]);
      const r = await reconcile(presetLinks(p ?? { version: 2, name: "default", masterVol: 1, channels: [], links: [] }), nodeKeys);
      console.log(`links aplicados: +${r.added.length} -${r.removed.length} (errores: ${r.errors.length})`);
      for (const a of r.added) console.log("  +", a);
      break;
    }
    case "fx": {
      const { fxOn, fxOff, fxStatus, DEFAULT_FILTER } = await import("./core/fx.js");
      const sub = args[0] ?? "status";
      if (sub === "on") {
        const fi = args.indexOf("--filter");
        const filter = fi >= 0 ? args[fi + 1] : DEFAULT_FILTER;
        const st = await fxOn(PRESET_NAME, filter);
        console.log(`FX ON: ${st.fxNodeName} -> ffmpeg '${st.filter}' -> ${st.outNodeName} (pid ${st.pid}, ${st.removedLinks.length} enlaces dry desactivados)`);
      } else if (sub === "off") {
        await fxOff(true);
        console.log("FX OFF (enlaces del preset restaurados)");
      } else {
        console.log(JSON.stringify(await fxStatus(), null, 2));
      }
      break;
    }
    case "tui": {
      const { startPanel } = await import("./tui/panel.js");
      await startPanel();
      break;
    }
    default:
      console.log(`mixtop — banana-style headless mixer

comandos:
  status              lista nodos (sinks/sources/streams)
  ports [nodeId]      lista puertos (opcionalmente de un nodo)
  route <outP> <inP>  conecta puertos con pw-link
  unroute <outP> <inP> desconecta
  vol <node> <0..1>   volumen de un nodo
  mute <node> <0|1>   mute de un nodo
  tui                 TUI full-screen (renderer ANSI propio, ratón, truecolor)
  rec start [ids...]|stop|status|punch-in|punch-out|loop [s]|list  grabador (arma canales con recArm del preset)
  fx on [--filter F]|off|status   inserto FX (reverb+ampli ffmpeg) entre bus FX y salida F4
  apply               aplica los links del preset al grafo (reconciliador)
  flags globales: --preset/-p <nombre>   -r/--rec (graba directo con el preset)`);
  }
}

if (!maybeRelay(process.argv.slice(2))) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
