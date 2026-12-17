// src/core/reconcile.ts — reconciliador estado-deseado vs estado-real (Fase 0)
// Lee el grafo real (pw-dump), compara con los links deseados del preset (por hwKey)
// y aplica SOLO el diff con pw-link / pw-link -d. Log en ~/.local/state/mixtop/reconcile.log
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listPorts, listLinks, link, unlink } from "./pipewire.js";

const LOG = join(process.env.HOME ?? "~", ".local/state/mixtop/reconcile.log");

export interface ReconcileResult { added: string[]; removed: string[]; errors: string[]; }

function log(msg: string) {
  try {
    mkdirSync(join(LOG, ".."), { recursive: true });
    appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch { /* log best-effort */ }
}

/** desired: pares [outHwKey, inHwKey]. Aplica el diff sobre el grafo real. */
export async function reconcile(desiredIn: [string, string][], presetNodeKeys: string[] = []): Promise<ReconcileResult> {
  const res: ReconcileResult = { added: [], removed: [], errors: [] };
  // si hay un inserto FX activo (pw-cat entre bus FX y salida física), los enlaces directos
  // FX->salida no forman parte del estado deseado: el monitor sale SOLO por el wet
  let desired = desiredIn;
  let fxOut: string | null = null;
  try {
    const fx = JSON.parse(readFileSync("/tmp/mixtop-fx.json", "utf8"));
    if (fx?.running && fx.fxNodeName && fx.outNodeName) {
      fxOut = fx.outNodeName;
      desired = desiredIn.filter(
        ([o, i]) => !(o.startsWith(fx.fxNodeName + ":") && i.startsWith(fx.outNodeName + ":"))
      );
    }
  } catch { /* sin inserto FX activo */ }
  const ports = await listPorts();
  const byKey = new Map(ports.map((p) => [p.path, p]));
  const links = await listLinks();
  const real = new Set(links.map((l) => `${l.outPort}>${l.inPort}`));

  // deseado → ids (solo pares cuyos dos extremos existen ahora)
  const want = new Map<string, [number, number, string, string]>();
  for (const [ok, ik] of desired) {
    const o = byKey.get(ok), i = byKey.get(ik);
    if (!o || !i) continue; // dispositivo offline: se reengancha cuando vuelva
    want.set(`${o.id}>${i.id}`, [o.id, i.id, ok, ik]);
  }

  // alta de los que faltan
  for (const [key, [op, ip, ok, ik]] of want) {
    if (!real.has(key)) {
      try { await link(op, ip); res.added.push(`${ok} -> ${ik}`); log(`+ ${ok} -> ${ik}`); }
      catch (e: any) {
        const msg = String(e?.message ?? e);
        if (/File exists/.test(msg)) {
          // el input ya tiene otro link: quitar los que no estén en el preset y reintentar
          for (const l of links) {
            if (l.inPort !== ip || l.outPort === op) continue;
            const p = ports.find((pp) => pp.id === l.outPort);
            if (p?.path && !desired.some(([o]) => o === p.path)) { try { await unlink(l.outPort, ip); } catch { /* noop */ } }
          }
          try { await link(op, ip); res.added.push(`${ok} -> ${ik}`); } catch { /* ya estaba */ }
        } else res.errors.push(msg);
      }
    }
  }
  // baja de los que sobran: SOLO en puertos de entrada de nodos del preset (nuestros canales)
  const presetNodes = new Set(presetNodeKeys);
  for (const l of links) {
    const key = `${l.outPort}>${l.inPort}`;
    if (want.has(key)) continue;
    const inP = ports.find((pp) => pp.id === l.inPort);
    if (!inP?.path || !presetNodes.has(inP.path.split(":")[0])) continue; // no es nuestro: no tocar
    const outP = ports.find((pp) => pp.id === l.outPort);
    // con inserto FX activo, los enlaces pw-cat -> salida física son del inserto: no tocar
    if (fxOut && inP.path.startsWith(fxOut + ":") && /^(pw-cat|pw-play):/.test(outP?.path ?? "")) continue;
    try { await unlink(l.outPort, l.inPort); res.removed.push(key); log(`- ${key}`); }
    catch (e: any) { res.errors.push(String(e?.message ?? e)); }
  }
  return res;
}
