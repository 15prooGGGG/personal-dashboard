#!/usr/bin/env python3
"""Strom-Tab: Host-Helfer, läuft per Cron jede Minute (als lauri, ohne sudo).

Der Dashboard-Container misst den Strom selbst (RAPL-Zähler der CPU). Für die
Aufschlüsselung „wer verbraucht wie viel“ fehlen ihm aber zwei Dinge, die nur
der Host kennt:

  1. welcher Docker-Container hinter welcher cgroup-ID steckt (der Name),
  2. die CPU-Zeit von Prozessen, die in gar keiner cgroup laufen – vor allem
     die LXD-VM (qemu), die sonst im Topf „Kernel & Sonstiges“ landen würde.

Beides schreibt dieses Skript nach data/power-host.json. Es liest nur
öffentlich lesbare Dateien (/proc/<pid>/stat, cmdline) und `docker ps`.
"""
import json
import os
import subprocess
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "power-host.json")


def containers():
    try:
        out = subprocess.run(
            ["docker", "ps", "--no-trunc", "--format", "{{.ID}}\t{{.Names}}"],
            capture_output=True, text=True, timeout=20,
        ).stdout
    except Exception:
        return {}
    result = {}
    for line in out.splitlines():
        if "\t" in line:
            cid, name = line.split("\t", 1)
            result[cid.strip()] = name.strip()
    return result


def classify(cmd):
    """Gruppen-Schlüssel und Anzeigename für einen Prozess ohne cgroup."""
    exe = os.path.basename(cmd[0]) if cmd else ""
    if exe.startswith("qemu-system"):
        name = "VM"
        if "-name" in cmd:
            i = cmd.index("-name")
            if i + 1 < len(cmd):
                # libvirt schreibt "guest=foo,debug-threads=on", LXD nur "foo".
                name = cmd[i + 1].split(",")[0].replace("guest=", "")
        return "vm:" + name, "VM „%s“ (LXD)" % name
    if any("/snap/lxd/" in c for c in cmd[:2]) or exe in ("lxd", "lxcfs", "dnsmasq", "virtiofsd"):
        return "lxd", "LXD (VM-Verwaltung)"
    return "proc:" + exe, exe


def root_procs():
    try:
        with open("/sys/fs/cgroup/cgroup.procs") as f:
            pids = [p.strip() for p in f if p.strip()]
    except OSError:
        return []
    procs = []
    for pid in pids:
        try:
            with open("/proc/%s/cmdline" % pid, "rb") as f:
                cmd = [c.decode("utf-8", "replace") for c in f.read().split(b"\0") if c]
            if not cmd:
                continue  # Kernel-Thread
            with open("/proc/%s/stat" % pid) as f:
                fields = f.read().rsplit(")", 1)[1].split()
        except (OSError, IndexError):
            continue  # Prozess inzwischen beendet
        key, label = classify(cmd)
        procs.append({
            "pid": int(pid),
            "start": int(fields[19]),            # Startzeit -> erkennt PID-Wiederverwendung
            "ticks": int(fields[11]) + int(fields[12]),  # utime + stime
            "key": key,
            "label": label,
        })
    return procs


def main():
    data = {
        "ts": int(time.time()),
        "clkTck": os.sysconf("SC_CLK_TCK"),
        "containers": containers(),
        "procs": root_procs(),
    }
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, OUT)


if __name__ == "__main__":
    main()
