import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface MidiClient {
  id: number;
  name: string;
  ports: number[]; // port numbers
  connectedTo: string[];
}

export async function listMidi(): Promise<MidiClient[]> {
  const { stdout } = await run("aconnect", ["-l"]);
  const clients: MidiClient[] = [];
  const re = /client (\d+): '([^']+)'/;
  const portRe = /^\s+(\d+) '([^']+)'/;
  const connRe = /Connecting To: (.*)/;
  let cur: MidiClient | null = null;
  for (const line of stdout.split("\n")) {
    const m = line.match(re);
    if (m) {
      cur = { id: Number(m[1]), name: m[2], ports: [], connectedTo: [] };
      clients.push(cur);
      continue;
    }
    if (!cur) continue;
    const p = line.match(portRe);
    if (p) cur.ports.push(Number(p[1]));
    const c = line.match(connRe);
    if (c) cur.connectedTo.push(c[1].trim());
  }
  return clients;
}

export async function midiConnect(outClient: number, outPort: number, inClient: number, inPort: number): Promise<void> {
  await run("aconnect", [`${outClient}:${outPort}`, `${inClient}:${inPort}`]);
}

export async function midiDisconnect(outClient: number, outPort: number, inClient: number, inPort: number): Promise<void> {
  await run("aconnect", ["-d", `${outClient}:${outPort}`, `${inClient}:${inPort}`]);
}
