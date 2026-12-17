#!/usr/bin/env python3
"""mixtop — mixer headless sobre PipeWire (Python 3, 0 dependencias externas).

Modo local (Linux con PipeWire):  python3 mixtop.py status
Modo remoto (p.ej. PowerShell en Windows contra el server de audio):
    set MIXTOP_REMOTE_HOST=usuario@servidor-audio.local   (en PS)
    $env:MIXTOP_REMOTE_HOST="usuario@servidor-audio.local"
    python mixtop.py status
Todos los comandos se relanzan por SSH cuando MIXTOP_REMOTE_HOST está definido.
"""
import json
import os
import re
import shlex
import subprocess
import sys

REMOTE_HOST = os.environ.get("MIXTOP_REMOTE_HOST", "")
IS_REMOTE = bool(REMOTE_HOST) and os.environ.get("MIXTOP_LOCAL") != "1"

SSH_BASE = ["ssh", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=10"]


def _ssh_env():
    env = dict(os.environ)
    env["MIXTOP_LOCAL"] = "1"  # evitar bucle en el server
    askpass = "/tmp/askpass.sh"
    if os.path.exists(askpass) and "SSH_ASKPASS" not in env:
        env["SSH_ASKPASS"] = askpass
        env["SSH_ASKPASS_REQUIRE"] = "force"
        env.setdefault("DISPLAY", ":0")
    return env


def run(cmd, args, binary=False, timeout=60):
    """Ejecuta cmd+args en local, o por SSH si MIXTOP_REMOTE_HOST está puesto.
    Devuelve stdout (bytes si binary=True, str si no)."""
    if IS_REMOTE:
        remote = " ".join([cmd] + [shlex.quote(str(a)) for a in args])
        argv = SSH_BASE + [REMOTE_HOST, remote]
    else:
        argv = [cmd] + [str(a) for a in args]
    p = subprocess.run(argv, capture_output=True, timeout=timeout, env=_ssh_env() if IS_REMOTE else None)
    if p.returncode != 0:
        err = p.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(f"{cmd} falló (rc={p.returncode}): {err[:300]}")
    return p.stdout if binary else p.stdout.decode("utf-8", "replace")


def run_bg(cmd, args):
    """Lanza un proceso en background (remoto: nohup ... &). Devuelve True si arrancó."""
    if IS_REMOTE:
        remote = " ".join([cmd] + [shlex.quote(str(a)) for a in args])
        run("bash", ["-c", f"nohup {remote} >/dev/null 2>&1 & echo $!"])
    else:
        subprocess.Popen([cmd] + [str(a) for a in args],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         stdin=subprocess.DEVNULL, start_new_session=True)
    return True


# ---------- pw-dump con saneado de bytes (mismo fix que la versión TS) ----------

def pw_dump():
    raw = run("pw-dump", [], binary=True, timeout=120)
    # saneado a nivel de bytes: fuera bytes de control salvo \n \t, y patrón roto \u00XX"<basura>
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        b = raw[i]
        if (b == 0x5C and i + 6 < n and raw[i+1] == 0x75 and raw[i+2] == 0x30 and raw[i+3] == 0x30
                and raw[i+6] == 0x22):
            out += raw[i:i+7]
            i += 7
            while i < n and raw[i] not in (0x22, 0x2C, 0x0A):
                i += 1
            continue
        if b < 0x20 and b not in (0x0A, 0x09):
            i += 1
            continue
        if b == 0x7F:
            i += 1
            continue
        out.append(b)
        i += 1
    text = out.decode("utf-8", "replace")
    # pw-dump puede emitir varios arrays JSON concatenados
    all_objs = []
    pos = 0
    while True:
        start = text.find("[", pos)
        if start < 0:
            break
        depth = 0
        in_str = False
        esc = False
        end = -1
        for j in range(start, len(text)):
            c = text[j]
            if in_str:
                if esc:
                    esc = False
                elif c == "\\":
                    esc = True
                elif c == '"':
                    in_str = False
            elif c == '"':
                in_str = True
            elif c in "[{":
                depth += 1
            elif c in "]}":
                depth -= 1
                if depth == 0:
                    end = j
                    break
        if end < 0:
            break
        try:
            arr = json.loads(text[start:end+1])
            if isinstance(arr, list):
                all_objs.extend(arr)
        except json.JSONDecodeError:
            pass
        pos = end + 1
    return all_objs


def list_nodes():
    d = pw_dump()
    nodes = []
    for o in d:
        if o.get("type") == "PipeWire:Interface:Node":
            props = (o.get("info") or {}).get("props") or {}
            nodes.append({
                "id": o.get("id"),
                "name": props.get("node.name", "?"),
                "description": props.get("node.description", ""),
                "mediaClass": props.get("media.class", ""),
            })
    return sorted(nodes, key=lambda x: x["id"])


def list_ports(node_id=None):
    d = pw_dump()
    ports = []
    for o in d:
        if o.get("type") != "PipeWire:Interface:Port":
            continue
        if node_id is not None and o.get("info", {}).get("node-id") != node_id:
            continue
        props = (o.get("info") or {}).get("props") or {}
        direction = (o.get("info") or {}).get("direction", "")
        ports.append({
            "id": o.get("id"),
            "nodeId": (o.get("info") or {}).get("node-id"),
            "name": props.get("port.name", "?"),
            "direction": direction,
            "channel": props.get("audio.channel", ""),
            "path": props.get("object.path", ""),
        })
    return sorted(ports, key=lambda x: x["id"])


def link(a, b):
    run("pw-link", [a, b])


def unlink(a, b):
    run("pw-link", ["-d", a, b])


def set_volume(node, vol):
    run("wpctl", ["set-volume", str(node), str(vol)])


def set_mute(node, mute):
    run("wpctl", ["set-mute", str(node), "true" if mute else "false"])


# ---------- comandos CLI ----------

def cmd_status():
    try:
        out = run("bash", ["-c",
            "pw-top -b -n 1 2>/dev/null | head -1; "
            "pw-metadata -t 0 2>/dev/null | head -0; "
            "grep -E 'default.audio.sink|quantum' ~/.config/pipewire/pipewire.conf.d/*.conf 2>/dev/null | head -4"])
        for line in out.splitlines():
            if line.strip():
                print(line)
    except RuntimeError:
        pass
    for n in list_nodes():
        mc = n["mediaClass"]
        kind = ("SINK  " if "Sink" in mc else "SOURCE" if "Source" in mc
                else "STREAM" if "Stream" in mc else "node  ")
        desc = n["description"] or n["name"]
        print(f"{str(n['id']).rjust(4)} {kind} {desc}")


def cmd_ports(node_id=None):
    for p in list_ports(node_id):
        ch = p["channel"] or ""
        print(f"{str(p['id']).rjust(4)} node={p['nodeId']} {p['direction']:<6} {p['name']} {ch}")


def cmd_rec(sub, args):
    """rec start|stop|status — en remoto usa nohup pw-record; en local, Popen."""
    if sub == "start":
        target = args[0] if args else "80"
        out = args[1] if len(args) > 1 else "~/mixtop/recordings/py-rec.wav"
        out = os.path.expanduser(out)
        run_bg("pw-record", ["--rate", "48000", "--target", str(target), out])
        print(f"grabando nodo {target} → {out}")
    elif sub == "stop":
        if IS_REMOTE:
            run("bash", ["-c", "pkill -f 'pw-record.*py-rec' && echo detenido || echo no estaba activo"])
        else:
            subprocess.run(["pkill", "-f", "pw-record.*py-rec"])
            print("detenido")
    else:
        if IS_REMOTE:
            out = run("bash", ["-c", "pgrep -af pw-record || echo 'sin procesos pw-record'"])
        else:
            out = subprocess.run(["pgrep", "-af", "pw-record"], capture_output=True).stdout.decode()
        print(out.strip() or "(sin grabación activa)")


def cmd_tui():
    """TUI mínima full-screen ANSI (funciona en Windows Terminal y Linux).
    Teclas: r=refresh, q=quit. En remoto refresca vía SSH."""
    import time
    is_win = os.name == "nt"
    if is_win:
        import msvcrt
    else:
        import termios, tty

    def clear():
        sys.stdout.write("\x1b[2J\x1b[H")
        sys.stdout.flush()

    def getkey():
        if is_win:
            if msvcrt.kbhit():
                return msvcrt.getwch().lower()
            return ""
        fd = sys.stdin.fileno()
        old = termios.tcgetattr(fd)
        try:
            tty.setcbreak(fd)
            import select
            r, _, _ = select.select([sys.stdin], [], [], 0.1)
            if r:
                return sys.stdin.read(1).lower()
            return ""
        finally:
            termios.tcsetattr(fd, termios.TCSADRAIN, old)

    try:
        while True:
            clear()
            print("mixtop (python) — modo " + ("REMOTO " + REMOTE_HOST if IS_REMOTE else "LOCAL"))
            print("─" * 60)
            try:
                nodes = list_nodes()
                for n in nodes[:40]:
                    mc = n["mediaClass"]
                    kind = ("SINK" if "Sink" in mc else "SRC " if "Source" in mc
                            else "STRM" if "Stream" in mc else "node")
                    print(f"{str(n['id']).rjust(4)} {kind} {n['description'] or n['name']}")
            except RuntimeError as e:
                print("ERROR:", e)
            print("─" * 60)
            print("[r]efrescar  [q]uit")
            sys.stdout.flush()
            k = ""
            t0 = time.time()
            while time.time() - t0 < 2.0:
                k = getkey()
                if k:
                    break
                time.sleep(0.05)
            if k == "q":
                break
    finally:
        clear()
        print("bye")


HELP = """mixtop (python) — comandos:
  status              lista nodos del grafo PipeWire
  ports [nodeId]      lista puertos
  route <outP> <inP>  conecta con pw-link
  unroute <outP> <inP> desconecta
  vol <node> <0..1>   volumen (wpctl)
  mute <node> <0|1>   mute (wpctl)
  rec start [nodo] [wav] | stop | status   grabación rápida pw-record
  tui                 panel full-screen ANSI (r=refresh, q=quit)

Modo remoto: define MIXTOP_REMOTE_HOST (p.ej. usuario@servidor-audio.local)
  PS:   $env:MIXTOP_REMOTE_HOST="usuario@servidor-audio.local"; python mixtop.py status
  CMD:  set MIXTOP_REMOTE_HOST=usuario@servidor-audio.local && python mixtop.py status
"""


def main():
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help", "help"):
        print(HELP)
        return
    cmd, rest = args[0], args[1:]
    if cmd == "status":
        cmd_status()
    elif cmd == "ports":
        cmd_ports(int(rest[0]) if rest else None)
    elif cmd == "route":
        link(rest[0], rest[1]); print(f"linked {rest[0]} -> {rest[1]}")
    elif cmd == "unroute":
        unlink(rest[0], rest[1]); print(f"unlinked {rest[0]} -> {rest[1]}")
    elif cmd == "vol":
        set_volume(rest[0], rest[1]); print(f"node {rest[0]} vol={rest[1]}")
    elif cmd == "mute":
        set_mute(rest[0], rest[1] == "1"); print(f"node {rest[0]} mute={rest[1]}")
    elif cmd == "rec":
        cmd_rec(rest[0] if rest else "status", rest[1:])
    elif cmd == "tui":
        cmd_tui()
    else:
        print(f"comando desconocido: {cmd}\n")
        print(HELP)
        sys.exit(1)


if __name__ == "__main__":
    main()
