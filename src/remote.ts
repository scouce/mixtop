import { spawn } from "node:child_process";
import * as fs from "node:fs";

// Modo remoto: si MIXTOP_REMOTE_HOST está definido (p.ej. "usuario@192.0.2.10"),
// el CLI no ejecuta nada en local: relanza todo por SSH contra el server y sale con su exit code.
// En el server MIXTOP_LOCAL=1 evita el bucle.
export function remoteHost(): string | null {
  if (process.env.MIXTOP_LOCAL === "1") return null;
  const h = process.env.MIXTOP_REMOTE_HOST;
  return h && h.length > 0 ? h : null;
}

const esc = (a: string) => `'${a.replace(/'/g, `'\\''`)}'`;

export function maybeRelay(argv: string[]): boolean {
  const host = remoteHost();
  if (!host) return false;
  const remoteCmd = `node ~/mixtop/dist/index.js ${argv.map(esc).join(" ")}`;
  const sshArgs = ["-o", "StrictHostKeyChecking=no"];
  if (argv[0] === "tui") sshArgs.push("-t"); // tty para la TUI full-screen
  sshArgs.push(host, remoteCmd);
  const env: Record<string, string> = { ...process.env, MIXTOP_LOCAL: "1" } as any;
  // askpass automático si existe (Git Bash en Windows con /tmp/askpass.sh)
  if (fs.existsSync("/tmp/askpass.sh") && !env.SSH_ASKPASS) {
    env.SSH_ASKPASS = "/tmp/askpass.sh";
    env.SSH_ASKPASS_REQUIRE = "force";
    env.DISPLAY = env.DISPLAY || ":0";
  }
  const p = spawn("ssh", sshArgs, { stdio: "inherit", env });
  p.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal as any);
    process.exit(code ?? 0);
  });
  p.on("error", (e) => { console.error("ssh no disponible:", e.message); process.exit(1); });
  return true;
}
