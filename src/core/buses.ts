import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { listNodes } from "./pipewire.js";

const run = promisify(execFile);

export const BUSES = [
  { name: "mixtop.MIX1", desc: "MIX 1", kind: "mix" },
  { name: "mixtop.MIX2", desc: "MIX 2", kind: "mix" },
  { name: "mixtop.FX1", desc: "FX 1", kind: "fx" },
  { name: "mixtop.FX2", desc: "FX 2", kind: "fx" },
] as const;

/** Crea los buses virtuales como null-sinks persistentes del servidor. */
export async function ensureBuses(): Promise<void> {
  const nodes = await listNodes();
  for (const b of BUSES) {
    if (nodes.some((n) => n.name === b.name)) continue;
    await run("pw-cli", [
      "load-module", "libpipewire-module-null-sink",
      `sink_name=${b.name}`, `node.description=${b.desc}`, "media.class=Audio/Sink",
    ]).catch(() => {});
  }
}
