// ===========================================================================
// Strom-Tab: Messtakt. Liest alle 10 s die Zähler, summiert je Minute und
// schreibt die Minute in die Datenbank (samt Stunden- und Dienstsummen).
// Gestartet in server/index.js nach app.listen().
// ===========================================================================
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  findRapl,
  readRaplUj,
  raplDeltaUj,
  readCpuTicks,
  readPowerSupplies,
  readDisplay,
  readCgroups,
  readHostSnapshot
} from './sensors.js'
import { DEFAULTS, SPECIAL, classifyCgroup, intervalEnergy, attribute, learnIdlePkgW, calibrateRestW } from './model.js'
import { saveMinute, getMeta, setMeta, getMinutes, pruneMinutes, firstMinuteTs } from './db.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../data')
export const HOST_FILE = process.env.POWER_HOST_FILE || path.join(DATA_DIR, 'power-host.json')

const SAMPLE_MS = 10_000
const LEARN_EVERY_S = 30 * 60
const CAL_KEEP = 1080 // Akku-Messpunkte (à 10 s) = 3 Stunden

const S = {
  timer: null,
  rapl: null,
  cgroupsOk: false,
  prev: null,
  acc: null,
  live: null,
  labels: new Map(),
  procTicks: new Map(),
  snapTs: null,
  snapshot: null,
  calBuf: [],
  dischargingSince: null,
  lastLearn: 0,
  lastPrune: 0,
  sinceKnown: false,
  settings: null
}

// --- Einstellungen (gespeichert + gelernt + Standard) -------------------------------
export function getSettings() {
  if (S.settings) return S.settings
  const saved = getMeta('settings') || {}
  const cal = getMeta('calibration')
  const idle = getMeta('idle')
  S.settings = {
    priceCt: saved.priceCt ?? DEFAULTS.priceCt,
    priceIsDefault: saved.priceCt == null,
    efficiency: saved.efficiency ?? DEFAULTS.efficiency,
    restW: cal?.restW ?? DEFAULTS.restW,
    restSource: cal?.restW != null ? 'kalibriert' : 'schaetzung',
    calibratedAt: cal?.at ?? null,
    calibrationSamples: cal?.n ?? 0,
    idlePkgW: idle?.pkgW ?? DEFAULTS.idlePkgW,
    idleLearnedAt: idle?.at ?? null,
    displayBaseW: DEFAULTS.displayBaseW,
    displayMaxW: DEFAULTS.displayMaxW
  }
  return S.settings
}

export function saveSettings(patch) {
  setMeta('settings', { ...(getMeta('settings') || {}), ...patch })
  S.settings = null
  return getSettings()
}

// --- Status für die API ---------------------------------------------------------------
export function getLive() {
  return S.live
}

export function getStatus() {
  const snap = S.snapshot
  return {
    running: !!S.timer,
    rapl: !!S.rapl,
    cgroups: S.cgroupsOk,
    hostSnapshotAgeS: snap?.ts ? Math.round(Date.now() / 1000 - snap.ts) : null
  }
}

// --- Messung ---------------------------------------------------------------------------
function newAcc(minute) {
  return { minute, secs: 0, pkgJ: 0, measuredJ: 0, measuredSecs: 0, displayJ: 0, busyS: 0, totalS: 0, groups: new Map(), onAc: null }
}

function addGroup(acc, { key, label }, cpuS) {
  if (!(cpuS > 0)) return
  acc.groups.set(key, (acc.groups.get(key) ?? 0) + cpuS)
  S.labels.set(key, label)
}

// CPU-Zeit der Prozesse ohne cgroup (LXD-VM) aus dem Host-Helfer, je Prozess
// als Differenz zum letzten Stand. Neue Prozesse zählen erst ab dem 2. Stand.
function processSnapshot(snap, acc) {
  const tck = snap.clkTck || 100
  const next = new Map()
  for (const p of snap.procs || []) {
    const id = `${p.pid}:${p.start}`
    const before = S.procTicks.get(id)
    if (before != null && p.ticks >= before) addGroup(acc, p, (p.ticks - before) / tck)
    next.set(id, p.ticks)
  }
  S.procTicks = next
}

function sample() {
  const now = Date.now()
  const settings = getSettings()
  const minute = Math.floor(now / 60000)
  if (S.acc && minute !== S.acc.minute) flush(now)
  if (!S.acc) S.acc = newAcc(minute)
  const acc = S.acc

  const uj = readRaplUj(S.rapl)
  const ticks = readCpuTicks()
  const cg = readCgroups()
  S.cgroupsOk = cg != null
  const snap = readHostSnapshot(HOST_FILE)
  S.snapshot = snap
  const ps = readPowerSupplies()
  const disp = readDisplay()
  const onAc = ps.ac ? ps.ac.online : null
  const discharging = ps.battery?.status === 'Discharging' && onAc !== true && ps.battery.powerW > 0
  const dispW = disp.internal ? settings.displayBaseW + settings.displayMaxW * (disp.brightness ?? 1) : 0

  const p = S.prev
  if (p) {
    const dt = (now - p.t) / 1000
    const dUj = raplDeltaUj(p.uj, uj, S.rapl?.maxUj)
    const pkgJ = dUj == null ? null : dUj / 1e6
    // Lücken (> 2 min, z. B. Standby) und unplausible Sprünge verwerfen.
    if (dt > 0.5 && dt < 120 && pkgJ != null && pkgJ / dt < 100) {
      acc.secs += dt
      acc.pkgJ += pkgJ
      acc.displayJ += dispW * dt
      let util = null
      if (ticks && p.ticks) {
        const busy = (ticks.busy - p.ticks.busy) / 100
        const total = (ticks.total - p.ticks.total) / 100
        if (busy >= 0 && total > 0) {
          acc.busyS += busy
          acc.totalS += total
          util = busy / total
        }
      }
      if (cg && p.cg) {
        for (const [rel, u] of cg) {
          const before = p.cg.get(rel)
          if (before != null && u >= before) addGroup(acc, classifyCgroup(rel, snap?.containers), (u - before) / 1e6)
        }
      }
      const pkgW = pkgJ / dt
      let measuredJ = 0
      if (discharging) {
        measuredJ = ps.battery.powerW * dt
        acc.measuredJ += measuredJ
        acc.measuredSecs += dt
        // Erste Minute nach dem Abstecken auslassen – der Akkuwert läuft nach.
        if (S.dischargingSince && now - S.dischargingSince > 60_000) S.calBuf.push({ batW: ps.battery.powerW, pkgW, dispW })
      }
      const e = intervalEnergy({
        secs: dt,
        pkgJ,
        measuredJ,
        measuredSecs: discharging ? dt : 0,
        displayJ: dispW * dt,
        restW: settings.restW,
        efficiency: settings.efficiency
      })
      S.live = {
        at: new Date(now).toISOString(),
        wallW: e.wallW,
        dcW: e.dcW,
        pkgW: e.pkgW,
        restW: (e.restWh * 3600) / dt,
        displayW: (e.displayWh * 3600) / dt,
        lossW: (e.lossWh * 3600) / dt,
        util,
        onAc,
        src: e.src
      }
    }
  }
  if (snap && snap.ts !== S.snapTs) {
    processSnapshot(snap, acc)
    S.snapTs = snap.ts
  }
  S.dischargingSince = discharging ? (S.dischargingSince ?? now) : null
  acc.onAc = onAc
  S.prev = { t: now, uj, ticks, cg }
}

function flush(now) {
  const acc = S.acc
  S.acc = null
  if (!acc || acc.secs < 5) return
  const st = getSettings()
  const e = intervalEnergy({
    secs: acc.secs,
    pkgJ: acc.pkgJ,
    measuredJ: acc.measuredJ,
    measuredSecs: acc.measuredSecs,
    displayJ: acc.displayJ,
    restW: st.restW,
    efficiency: st.efficiency
  })
  const attr = attribute({
    wallWh: e.wallWh,
    pkgWh: e.pkgWh,
    secs: acc.secs,
    idlePkgW: st.idlePkgW,
    efficiency: st.efficiency,
    cpuByGroup: acc.groups,
    busySecs: acc.busyS
  })
  let cpuSum = 0
  for (const v of acc.groups.values()) cpuSum += v
  const groups = new Map()
  const label = (k) => SPECIAL[k] ?? S.labels.get(k) ?? k
  for (const [k, wh] of attr) groups.set(k, { label: label(k), wh, cpuS: acc.groups.get(k) ?? 0 })
  for (const [k, cpu] of acc.groups) if (!groups.has(k)) groups.set(k, { label: label(k), wh: 0, cpuS: cpu })
  if (groups.has('kernel')) groups.get('kernel').cpuS = Math.max(0, acc.busyS - cpuSum)

  saveMinute(
    {
      ts: acc.minute * 60,
      secs: acc.secs,
      wallWh: e.wallWh,
      pkgWh: e.pkgWh,
      restWh: e.restWh,
      displayWh: e.displayWh,
      lossWh: e.lossWh,
      util: acc.totalS > 0 ? acc.busyS / acc.totalS : null,
      onAc: acc.onAc,
      src: e.src
    },
    groups
  )

  const nowS = Math.floor(now / 1000)
  if (!S.sinceKnown) {
    // Beginn der Messung einmalig merken (Minutenwerte werden nach 40 Tagen gelöscht).
    if (getMeta('since') == null) setMeta('since', firstMinuteTs() ?? acc.minute * 60)
    S.sinceKnown = true
  }
  if (S.calBuf.length) updateCalibration(nowS)
  if (nowS - S.lastLearn >= LEARN_EVERY_S) learn(nowS)
  if (nowS - S.lastPrune >= 86400) {
    pruneMinutes(nowS - 40 * 86400)
    S.lastPrune = nowS
  }
}

// Restliche Hardware aus den Akku-Messungen ableiten (Median).
function updateCalibration(nowS) {
  const samples = [...(getMeta('calSamples') || []), ...S.calBuf].slice(-CAL_KEEP)
  S.calBuf = []
  setMeta('calSamples', samples)
  const restW = calibrateRestW(samples)
  if (restW != null) {
    setMeta('calibration', { restW, at: new Date(nowS * 1000).toISOString(), n: samples.length })
    S.settings = null
  }
}

// Leerlaufleistung des Prozessors aus den letzten 3 Tagen lernen.
function learn(nowS) {
  S.lastLearn = nowS
  const rows = getMinutes(nowS - 3 * 86400)
    .filter((r) => r.secs > 20 && r.util != null)
    .map((r) => ({ pkgW: (r.pkg_wh * 3600) / r.secs, util: r.util }))
  const pkgW = learnIdlePkgW(rows)
  if (pkgW != null) {
    setMeta('idle', { pkgW, at: new Date(nowS * 1000).toISOString(), n: rows.length })
    S.settings = null
  }
}

export function startPowerSampler() {
  if (S.timer) return
  S.rapl = findRapl()
  if (!S.rapl) {
    console.warn('strom: kein lesbarer RAPL-Zähler – Strommessung aus (im Container /host/powercap einhängen).')
    return
  }
  const tick = () => {
    try {
      sample()
    } catch (err) {
      console.error('strom:', err.message)
    }
  }
  tick()
  S.timer = setInterval(tick, SAMPLE_MS)
  console.log(`strom: Messung läuft (${S.rapl.dir})`)
}
