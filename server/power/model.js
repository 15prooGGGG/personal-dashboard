// ===========================================================================
// Strom-Tab: Rechenmodell (reine Funktionen, getestet in power.test.js).
// ---------------------------------------------------------------------------
// Was an der Steckdose ankommt, setzt sich so zusammen:
//
//   Prozessor & Grafik   gemessen (RAPL-Zähler im Chip)
//   Restliche Hardware   RAM, SSD, WLAN, Mainboard, Lüfter – nicht messbar,
//                        daher Schätzwert; wird automatisch durch eine echte
//                        Messung ersetzt, sobald der Laptop einmal ein paar
//                        Minuten am Akku läuft (dann misst der Akku alles).
//   Bildschirm           nur wenn das interne Panel an ist
//   Netzteil-Verluste    Wirkungsgrad des Ladegeräts (Standard 85 %)
//
// Aufteilung auf Dienste: Der Prozessor braucht im Leerlauf eine Grundleistung
// (idlePkgW). Alles darüber wird nach CPU-Zeit auf Container/Dienste verteilt.
// Der Rest (Leerlauf + übrige Hardware + Verluste) ist die „Grundlast“.
// ===========================================================================

export const DEFAULTS = {
  priceCt: 37, // ct/kWh – Annahme (deutscher Durchschnitt 2026), im Tab änderbar
  efficiency: 0.85, // Wirkungsgrad Netzteil bei geringer Last
  restW: 3.0, // Schätzwert übrige Hardware bei zugeklapptem Laptop
  displayBaseW: 0.6,
  displayMaxW: 2.2,
  idlePkgW: 2.0 // Startwert, bis genug Messdaten für das Lernen da sind
}

// --- Bezeichnungen ---------------------------------------------------------------
export const CONTAINER_LABELS = {
  'crafty-container': 'Minecraft-Server (Crafty)',
  'personal-dashboard': 'Dashboard (diese Seite)',
  'personal-dashboard-signal': 'Signal-Anbindung',
  'personal-dashboard-syncthing': 'Syncthing (Obsidian)',
  'playit-agent': 'playit.gg-Tunnel',
  wordpress: 'WordPress',
  'wordpress-db': 'WordPress-Datenbank',
  'big-bear-myspeed-app-1': 'MySpeed',
  dashy: 'Dashy',
  portainer: 'Portainer',
  'freundeattack-dashboard': 'Freundeattack-Dashboard',
  esatek: 'Esatek'
}

const SERVICE_GROUPS = [
  [/^(docker|containerd)\.service$/, 'svc:docker', 'Docker-Engine'],
  [/^casaos/, 'svc:casaos', 'CasaOS'],
  [/^snap\.lxd\./, 'lxd', 'LXD (VM-Verwaltung)'],
  [/^tailscaled\.service$/, 'svc:tailscale', 'Tailscale'],
  [/^rclone\.service$/, 'svc:rclone', 'rclone']
]

export const SPECIAL = {
  base: 'Grundlast (Leerlauf, Hardware, Netzteil)',
  kernel: 'Linux-Kernel & Sonstiges'
}

// cgroup-Pfad -> { key, label }
export function classifyCgroup(rel, containers = {}) {
  const parts = rel.split('/')
  if (parts[0] === 'system.slice' && parts[1]) {
    const n = parts[1]
    const m = /^docker-([0-9a-f]{12,64})\.scope$/.exec(n)
    if (m) {
      const id = m[1]
      const name = containers[id] ?? Object.entries(containers).find(([cid]) => cid.startsWith(id) || id.startsWith(cid))?.[1]
      if (name) return { key: `ct:${name}`, label: CONTAINER_LABELS[name] ?? name }
      return { key: `ct:${id.slice(0, 12)}`, label: `Container ${id.slice(0, 12)}` }
    }
    for (const [re, key, label] of SERVICE_GROUPS) if (re.test(n)) return { key, label }
    return { key: 'svc:system', label: 'Systemdienste' }
  }
  if (rel === 'user.slice') return { key: 'user', label: 'Deine Sitzungen (Claude Code, SSH)' }
  if (rel === 'init.scope') return { key: 'svc:system', label: 'Systemdienste' }
  if (rel.startsWith('machine.slice')) return { key: 'vm:libvirt', label: 'Virtuelle Maschinen' }
  if (rel.startsWith('lxc.payload')) return { key: `lxc:${rel.slice(12)}`, label: `LXD-Container ${rel.slice(12)}` }
  return { key: `other:${rel}`, label: rel }
}

// --- Leistung eines Messabschnitts ------------------------------------------------------
// secs: gemessene Sekunden, pkgJ: Energie laut RAPL, measured*: Akku-Messung
// (nur im Akkubetrieb). Gibt Wh je Komponente zurück; die Summe ergibt exakt wallWh.
export function intervalEnergy({ secs, pkgJ, measuredJ = 0, measuredSecs = 0, displayJ = 0, restW, efficiency }) {
  const pkgW = pkgJ / secs
  const dispW = displayJ / secs
  let dcW
  let src
  if (measuredSecs >= secs * 0.5 && measuredJ > 0) {
    dcW = measuredJ / measuredSecs
    src = 'akku'
  } else {
    dcW = pkgW + dispW + restW
    src = 'modell'
  }
  const pkgPart = Math.min(pkgW, dcW)
  const dispPart = Math.min(dispW, dcW - pkgPart)
  const restPart = dcW - pkgPart - dispPart
  const wallW = dcW / efficiency
  const h = secs / 3600
  return {
    src,
    pkgW,
    dcW,
    wallW,
    pkgWh: pkgPart * h,
    displayWh: dispPart * h,
    restWh: restPart * h,
    lossWh: (wallW - dcW) * h,
    wallWh: wallW * h
  }
}

// Verteilt die Energie eines Abschnitts auf Dienste.
// cpuByGroup: Map key -> CPU-Sekunden, busySecs: CPU-Sekunden laut /proc/stat.
export function attribute({ wallWh, pkgWh, secs, idlePkgW, efficiency, cpuByGroup, busySecs }) {
  const out = new Map()
  const dynPkgWh = Math.max(0, pkgWh - (idlePkgW * secs) / 3600)
  const dynWallWh = Math.min(wallWh, dynPkgWh / efficiency)
  let sum = 0
  for (const v of cpuByGroup.values()) if (v > 0) sum += v
  const denom = Math.max(busySecs || 0, sum)
  if (denom <= 0 || dynWallWh <= 0) {
    out.set('base', wallWh)
    return out
  }
  let assigned = 0
  for (const [k, cpu] of cpuByGroup) {
    if (!(cpu > 0)) continue
    const wh = (dynWallWh * cpu) / denom
    out.set(k, (out.get(k) ?? 0) + wh)
    assigned += wh
  }
  const kernel = dynWallWh - assigned
  if (kernel > 1e-12) out.set('kernel', kernel)
  out.set('base', wallWh - dynWallWh)
  return out
}

// --- Lernen ---------------------------------------------------------------------------
export function quantile(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

export function median(values) {
  return quantile([...values].sort((a, b) => a - b), 0.5)
}

// Leerlaufleistung des Prozessors aus Minutenwerten [{ pkgW, util }]:
// lineare Regression pkgW = a + b·Auslastung, a = Leistung bei 0 % Last.
// Begrenzt auf das 5-%-Quantil (Leerlauf kann nicht über den ruhigsten
// gemessenen Minuten liegen). Ohne genug Streuung: einfach das Quantil.
export function learnIdlePkgW(rows) {
  const ok = rows.filter((r) => r.pkgW > 0 && r.util >= 0 && r.util <= 1)
  if (ok.length < 30) return null
  const p5 = quantile(ok.map((r) => r.pkgW).sort((a, b) => a - b), 0.05)
  const n = ok.length
  const mu = ok.reduce((s, r) => s + r.util, 0) / n
  const mp = ok.reduce((s, r) => s + r.pkgW, 0) / n
  let cov = 0
  let varU = 0
  for (const r of ok) {
    cov += (r.util - mu) * (r.pkgW - mp)
    varU += (r.util - mu) ** 2
  }
  cov /= n
  varU /= n
  if (varU > 1e-4 && cov > 0) {
    const a = mp - (cov / varU) * mu
    return Math.min(p5, Math.max(a, p5 * 0.25))
  }
  return p5
}

// Restliche Hardware aus Akku-Messungen [{ batW, pkgW, dispW }].
export function calibrateRestW(samples) {
  const vals = samples.map((s) => s.batW - s.pkgW - (s.dispW || 0)).filter((v) => Number.isFinite(v) && v > 0 && v < 40)
  if (vals.length < 30) return null
  return median(vals)
}
