// ===========================================================================
// Strom-Tab: Messquellen des Laptops (alles nur lesend).
// ---------------------------------------------------------------------------
//   RAPL       Energiezähler des Prozessors (CPU + Grafik + Speichercontroller)
//              in Mikrojoule. Im Container per docker-compose nach /host/powercap
//              eingehängt – Docker blendet den Originalpfad sonst aus.
//   Akku       /sys/class/power_supply: Netzteil an/aus, Akku-Leistung (nur im
//              Akkubetrieb ein echter Messwert), Gesundheit, Zyklen.
//   /proc/stat CPU-Auslastung des ganzen Hosts (nicht pro Container getrennt).
//   cgroups    CPU-Zeit je Container/Dienst – Host-Baum unter /host/cgroup.
//   Bildschirm internes Panel an/aus + Helligkeit (Laptop läuft meist zugeklappt).
// ===========================================================================
import fs from 'node:fs'
import path from 'node:path'

const RAPL_CANDIDATES = [
  process.env.POWER_RAPL_DIR,
  '/host/powercap/intel-rapl/intel-rapl:0',
  '/sys/class/powercap/intel-rapl:0'
].filter(Boolean)
export const CGROUP_DIR = process.env.POWER_CGROUP_DIR || '/host/cgroup'
const PS_DIR = process.env.POWER_SUPPLY_DIR || '/sys/class/power_supply'

function readStr(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return null
  }
}
function readNum(file) {
  const s = readStr(file)
  if (s == null || s === '') return null
  const v = Number(s)
  return Number.isFinite(v) ? v : null
}
function list(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

// --- RAPL --------------------------------------------------------------------
// Liefert { dir, maxUj } des Paket-Zählers oder null, wenn keiner lesbar ist
// (z. B. beim Entwickeln ohne Root: die Datei ist nur für root lesbar).
export function findRapl() {
  for (const dir of RAPL_CANDIDATES) {
    if (readNum(path.join(dir, 'energy_uj')) != null) {
      return { dir, maxUj: readNum(path.join(dir, 'max_energy_range_uj')) ?? 2 ** 32, name: readStr(path.join(dir, 'name')) }
    }
  }
  return null
}

export function readRaplUj(rapl) {
  return rapl ? readNum(path.join(rapl.dir, 'energy_uj')) : null
}

// Differenz zweier Zählerstände. Der Zähler läuft bei maxUj über (hier ca.
// 65 kJ ≈ alle 3–4 Stunden) und beginnt wieder bei 0.
export function raplDeltaUj(prev, cur, maxUj) {
  if (prev == null || cur == null) return null
  return cur >= prev ? cur - prev : cur + (maxUj - prev)
}

// --- CPU-Auslastung ----------------------------------------------------------
// Erste Zeile von /proc/stat, in Ticks (USER_HZ = 100 je Sekunde und Kern).
// "guest" steckt bereits in "user" und wird deshalb nicht extra addiert.
export function parseProcStat(text) {
  const line = text.split('\n', 1)[0]
  const f = line.trim().split(/\s+/).slice(1).map(Number)
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = f
  const busy = user + nice + system + irq + softirq + steal
  return { busy, total: busy + idle + iowait }
}

export function readCpuTicks() {
  try {
    return parseProcStat(fs.readFileSync('/proc/stat', 'utf8'))
  } catch {
    return null
  }
}

// --- Netzteil + Akku -----------------------------------------------------------
export function readPowerSupplies(dir = PS_DIR) {
  let ac = null
  let battery = null
  for (const name of list(dir)) {
    const d = path.join(dir, name)
    const type = readStr(path.join(d, 'type'))
    if (type === 'Mains' && !ac) ac = { online: readNum(path.join(d, 'online')) === 1 }
    if (type === 'Battery' && !battery && readNum(path.join(d, 'present')) !== 0) {
      let powerUw = readNum(path.join(d, 'power_now'))
      if (powerUw == null) {
        const cur = readNum(path.join(d, 'current_now'))
        const volt = readNum(path.join(d, 'voltage_now'))
        if (cur != null && volt != null) powerUw = (cur * volt) / 1e6
      }
      const uwh = (f) => {
        const v = readNum(path.join(d, f))
        return v == null ? null : v / 1e6
      }
      battery = {
        name,
        status: readStr(path.join(d, 'status')),
        capacityPct: readNum(path.join(d, 'capacity')),
        powerW: powerUw == null ? null : Math.abs(powerUw) / 1e6,
        energyNowWh: uwh('energy_now'),
        energyFullWh: uwh('energy_full'),
        energyDesignWh: uwh('energy_full_design'),
        cycles: readNum(path.join(d, 'cycle_count')),
        model: readStr(path.join(d, 'model_name'))
      }
    }
  }
  return { ac, battery }
}

// Lenovo-„Akkuschonmodus“ (lädt nur bis ca. 60 %). null = nicht vorhanden.
export function readConservationMode() {
  const base = '/sys/bus/platform/drivers/ideapad_acpi'
  for (const dev of list(base)) {
    const v = readNum(path.join(base, dev, 'conservation_mode'))
    if (v != null) return v === 1
  }
  return null
}

// --- Bildschirm ----------------------------------------------------------------
export function readDisplay() {
  let internal = false
  let found = false
  for (const n of list('/sys/class/drm')) {
    if (!/-(eDP|LVDS|DSI)-\d+$/.test(n)) continue
    found = true
    const d = path.join('/sys/class/drm', n)
    if (readStr(path.join(d, 'enabled')) === 'enabled' && readStr(path.join(d, 'dpms')) !== 'Off') internal = true
  }
  let brightness = null
  for (const n of list('/sys/class/backlight')) {
    const b = readNum(path.join('/sys/class/backlight', n, 'brightness'))
    const m = readNum(path.join('/sys/class/backlight', n, 'max_brightness'))
    if (b != null && m) {
      brightness = b / m
      break
    }
  }
  return { found, internal, brightness }
}

// --- cgroups (CPU-Zeit je Dienst) --------------------------------------------------
function usageUsec(file) {
  const s = readStr(file)
  if (!s) return null
  const m = /^usage_usec (\d+)/m.exec(s)
  return m ? Number(m[1]) : null
}

// Map relativer cgroup-Pfad -> verbrauchte CPU-Zeit in Mikrosekunden.
// null, wenn der Host-Baum nicht eingehängt ist.
export function readCgroups(dir = CGROUP_DIR) {
  if (usageUsec(path.join(dir, 'cpu.stat')) == null) return null
  const out = new Map()
  const add = (rel) => {
    const u = usageUsec(path.join(dir, rel, 'cpu.stat'))
    if (u != null) out.set(rel, u)
  }
  for (const n of list(path.join(dir, 'system.slice'))) {
    if (/\.(service|scope|slice)$/.test(n)) add(`system.slice/${n}`)
  }
  add('user.slice')
  add('init.scope')
  // Weitere Top-Level-Gruppen, z. B. machine.slice (libvirt) oder lxc.payload.*
  for (const n of list(dir)) {
    if ((n.endsWith('.slice') && n !== 'system.slice' && n !== 'user.slice') || n.startsWith('lxc.payload')) add(n)
  }
  return out
}

// --- Host-Helfer (scripts/power-host-snapshot.py, Cron) ------------------------------
// Containernamen und CPU-Zeit der Prozesse ohne cgroup (LXD-VM). Wird nur neu
// geparst, wenn sich die Datei geändert hat.
let snapCache = { mtimeMs: 0, data: null }
export function readHostSnapshot(file) {
  try {
    const st = fs.statSync(file)
    if (st.mtimeMs !== snapCache.mtimeMs) {
      snapCache = { mtimeMs: st.mtimeMs, data: JSON.parse(fs.readFileSync(file, 'utf8')) }
    }
    return snapCache.data
  } catch {
    return null
  }
}
