// ===========================================================================
// Strom-Tab: Auswertung für GET /api/strom (Kennzahlen, Verläufe, Kosten,
// Aufschlüsselung, Akku, Hinweise). Tage und Monate in Berliner Ortszeit
// (TZ=Europe/Berlin im Container).
// ===========================================================================
import { getHours, getGroupHours, getMinutes, getMeta } from './db.js'
import { getSettings, getLive, getStatus } from './sampler.js'
import { readPowerSupplies, readConservationMode } from './sensors.js'

const DAY = 86400
const HOURS_PER_MONTH = 730.5 // 365,25 Tage / 12
const pad = (n) => String(n).padStart(2, '0')
const localDate = (ts) => {
  const d = new Date(ts * 1000)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const epoch = (d) => Math.floor(d.getTime() / 1000)

function emptySum() {
  return { wh: 0, secs: 0, pkg: 0, rest: 0, display: 0, loss: 0 }
}
function sumHours(hours, from, to = Infinity) {
  const s = emptySum()
  for (const h of hours) {
    if (h.ts < from || h.ts >= to) continue
    s.wh += h.wall_wh
    s.secs += h.secs
    s.pkg += h.pkg_wh
    s.rest += h.rest_wh
    s.display += h.display_wh
    s.loss += h.loss_wh
  }
  return s
}
const avgW = (s) => (s.secs > 0 ? (s.wh * 3600) / s.secs : null)

// Dienste eines Zeitraums, kleine (< 0,5 %) zu „Weitere Dienste“ zusammengefasst.
function groupBreakdown(groupRows, from, sum, price) {
  const by = new Map()
  for (const g of groupRows) {
    if (g.ts < from) continue
    const cur = by.get(g.grp) ?? { key: g.grp, label: g.label, wh: 0, cpuS: 0 }
    cur.wh += g.wh
    cur.cpuS += g.cpu_s
    cur.label = g.label
    by.set(g.grp, cur)
  }
  const total = [...by.values()].reduce((s, g) => s + g.wh, 0) || 1
  const list = []
  const other = { key: 'other', label: 'Weitere Dienste', wh: 0, cpuS: 0, count: 0 }
  for (const g of by.values()) {
    if (g.wh <= 0) continue
    const special = g.key === 'base' || g.key === 'kernel'
    if (!special && g.wh / total < 0.005) {
      other.wh += g.wh
      other.cpuS += g.cpuS
      other.count++
    } else list.push(g)
  }
  if (other.wh > 0) list.push(other)
  const perMonth = (wh) => (sum.secs > 0 ? ((wh * 3600) / sum.secs) * HOURS_PER_MONTH / 1000 : 0)
  return list
    .map((g) => ({
      ...g,
      share: g.wh / total,
      eur: (g.wh / 1000) * price,
      monthKwh: perMonth(g.wh),
      monthEur: perMonth(g.wh) * price,
      avgW: sum.secs > 0 ? (g.wh * 3600) / sum.secs : null
    }))
    .sort((a, b) => b.wh - a.wh)
}

function components(sum, st) {
  return [
    { key: 'pkg', label: 'Prozessor & Grafik', wh: sum.pkg, how: 'gemessen' },
    { key: 'rest', label: 'RAM, SSD, WLAN, Mainboard', wh: sum.rest, how: st.restSource === 'kalibriert' ? 'per Akku geeicht' : 'geschätzt' },
    { key: 'display', label: 'Bildschirm', wh: sum.display, how: 'geschätzt' },
    { key: 'loss', label: 'Netzteil-Verluste', wh: sum.loss, how: `${Math.round(st.efficiency * 100)} % Wirkungsgrad` }
  ].filter((c) => c.wh > 0 || c.key === 'pkg')
}

export function buildReport(nowMs = Date.now()) {
  const st = getSettings()
  const price = st.priceCt / 100
  const nowS = Math.floor(nowMs / 1000)
  const now = new Date(nowMs)
  const todayStart = epoch(new Date(now.getFullYear(), now.getMonth(), now.getDate()))
  const yesterdayStart = epoch(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const monthStart = epoch(new Date(now.getFullYear(), now.getMonth(), 1))
  const nextMonthStart = epoch(new Date(now.getFullYear(), now.getMonth() + 1, 1))
  const hourFloor = (ts) => Math.floor(ts / 3600) * 3600
  const from7 = hourFloor(nowS - 7 * DAY)
  const from30 = hourFloor(nowS - 30 * DAY)

  const hours = getHours(0)
  const groupRows = getGroupHours(Math.min(monthStart, from30))
  const live = getLive()

  // --- Kennzahlen ---
  const today = sumHours(hours, todayStart)
  const yesterday = sumHours(hours, yesterdayStart, todayStart)
  const month = sumHours(hours, monthStart)
  const week = sumHours(hours, from7)
  const all = sumHours(hours, 0)
  // Ø-Leistung als Basis der Hochrechnung: letzte 7 Tage (ab 10 Minuten Daten).
  const basisW = week.secs >= 600 ? avgW(week) : (live?.wallW ?? null)
  const kwh = (wh) => wh / 1000
  const proj = (hoursCount) => (basisW == null ? null : (basisW * hoursCount) / 1000)
  const monthHours = (nextMonthStart - monthStart) / 3600

  // --- Verläufe ---
  // 24 h in 5-Minuten-Schritten
  const minutes = getMinutes(nowS - DAY)
  const buckets = new Map()
  for (const m of minutes) {
    const b = Math.floor(m.ts / 300) * 300
    const cur = buckets.get(b) ?? { wh: 0, secs: 0 }
    cur.wh += m.wall_wh
    cur.secs += m.secs
    buckets.set(b, cur)
  }
  const day = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, v]) => ({ t: t * 1000, w: v.secs > 0 ? (v.wh * 3600) / v.secs : null }))
  const weekSeries = hours
    .filter((h) => h.ts >= from7 && h.secs > 0)
    .map((h) => ({ t: h.ts * 1000, w: (h.wall_wh * 3600) / h.secs }))

  // Tage (letzte 30, inkl. heute)
  const dayMap = new Map()
  for (const h of hours) {
    if (h.ts < from30 - DAY) continue
    const k = localDate(h.ts)
    const cur = dayMap.get(k) ?? { date: k, wh: 0, secs: 0 }
    cur.wh += h.wall_wh
    cur.secs += h.secs
    dayMap.set(k, cur)
  }
  const days = [...dayMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-30)
    .map((d) => ({ date: d.date, kwh: kwh(d.wh), eur: kwh(d.wh) * price, hours: d.secs / 3600 }))

  // Monate (alle)
  const monthMap = new Map()
  for (const h of hours) {
    const k = localDate(h.ts).slice(0, 7)
    const cur = monthMap.get(k) ?? { month: k, wh: 0, secs: 0 }
    cur.wh += h.wall_wh
    cur.secs += h.secs
    monthMap.set(k, cur)
  }
  const months = [...monthMap.values()]
    .sort((a, b) => b.month.localeCompare(a.month))
    .map((m) => {
      const [y, mo] = m.month.split('-').map(Number)
      const totalH = (epoch(new Date(y, mo, 1)) - epoch(new Date(y, mo - 1, 1))) / 3600
      const w = m.secs > 0 ? (m.wh * 3600) / m.secs : null
      return {
        month: m.month,
        kwh: kwh(m.wh),
        eur: kwh(m.wh) * price,
        avgW: w,
        coverage: m.secs / 3600 / totalH,
        projectedEur: w != null ? ((w * totalH) / 1000) * price : null
      }
    })

  // --- Aufschlüsselung je Zeitraum ---
  const ranges = { today: todayStart, '7d': from7, '30d': from30, month: monthStart }
  const breakdown = {}
  for (const [k, from] of Object.entries(ranges)) {
    const sum = sumHours(hours, from)
    breakdown[k] = {
      kwh: kwh(sum.wh),
      eur: kwh(sum.wh) * price,
      hours: sum.secs / 3600,
      components: components(sum, st).map((c) => ({ ...c, kwh: kwh(c.wh), eur: kwh(c.wh) * price, share: sum.wh > 0 ? c.wh / sum.wh : 0 })),
      groups: groupBreakdown(groupRows, from, sum, price)
    }
  }

  // --- Akku ---
  const { battery, ac } = readPowerSupplies()
  const akku = battery
    ? {
        status: battery.status,
        capacityPct: battery.capacityPct,
        healthPct: battery.energyFullWh && battery.energyDesignWh ? (battery.energyFullWh / battery.energyDesignWh) * 100 : null,
        energyFullWh: battery.energyFullWh,
        energyDesignWh: battery.energyDesignWh,
        cycles: battery.cycles,
        onAc: ac?.online ?? null,
        conservationMode: readConservationMode()
      }
    : null

  // --- Hinweise ---
  const hints = []
  const measuredH = all.secs / 3600
  if (measuredH < 24) {
    hints.push({
      id: 'young',
      tone: 'calm',
      title: `Erst ${measuredH < 1 ? `${Math.max(1, Math.round(measuredH * 60))} Minuten` : `${Math.round(measuredH)} Stunden`} Messdaten`,
      detail: 'Monats- und Jahreswerte sind bis dahin Hochrechnungen aus der bisherigen Durchschnittsleistung. Nach ein paar Tagen werden sie belastbar.'
    })
  }
  const top = (breakdown['7d'].groups || []).find((g) => g.key !== 'base' && g.key !== 'kernel' && g.key !== 'other')
  if (top && top.share >= 0.12 && week.secs >= 3600) {
    const vm = top.key.startsWith('vm:') ? top.key.slice(3) : null
    hints.push({
      id: 'top',
      tone: vm ? 'action' : 'info',
      title: `Größter Einzelverbraucher: ${top.label}`,
      detail:
        `${Math.round(top.share * 100)} % des Stroms der letzten Tage, hochgerechnet etwa ${fmtEur(top.monthEur * 12)} im Jahr.` +
        (vm ? ` Die VM läuft dauerhaft mit Last. Brauchst du sie gerade nicht, spart „lxc stop ${vm}“ diesen Anteil.` : '')
    })
  }
  if (st.restSource !== 'kalibriert') {
    hints.push({
      id: 'calibrate',
      tone: 'info',
      title: 'Genauer messen: Netzteil einmal 10 Minuten abziehen',
      detail:
        `Prozessor und Grafik misst der Chip selbst. RAM, SSD und Mainboard sind bis dahin geschätzt (${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(st.restW)} W). Läuft` +
        ' der Laptop ein paar Minuten am Akku, misst der Akku den echten Gesamtverbrauch – das Dashboard eicht die Schätzung damit automatisch.'
    })
  }
  return {
    asOf: new Date(nowMs).toISOString(),
    live,
    status: { ...getStatus(), since: (() => {
        const ts = getMeta('since') ?? hours[0]?.ts
        return ts ? new Date(ts * 1000).toISOString() : null
      })(), measuredHours: measuredH },
    settings: {
      priceCt: st.priceCt,
      priceIsDefault: st.priceIsDefault,
      efficiency: st.efficiency,
      restW: st.restW,
      restSource: st.restSource,
      calibratedAt: st.calibratedAt,
      idlePkgW: st.idlePkgW,
      idleLearnedAt: st.idleLearnedAt
    },
    kpis: {
      today: { kwh: kwh(today.wh), eur: kwh(today.wh) * price, hours: today.secs / 3600 },
      yesterday: { kwh: kwh(yesterday.wh), eur: kwh(yesterday.wh) * price, hours: yesterday.secs / 3600 },
      month: {
        label: now.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }),
        kwh: kwh(month.wh),
        eur: kwh(month.wh) * price,
        coverage: month.secs / Math.max(1, nowS - monthStart),
        projectedKwh: proj(monthHours),
        projectedEur: proj(monthHours) == null ? null : proj(monthHours) * price
      },
      year: { projectedKwh: proj(8766), projectedEur: proj(8766) == null ? null : proj(8766) * price },
      perDay: { kwh: proj(24), eur: proj(24) == null ? null : proj(24) * price },
      avgW: basisW,
      avgBasisHours: week.secs / 3600
    },
    series: { day, week: weekSeries, days },
    months,
    breakdown,
    battery: akku,
    hints
  }
}

function fmtEur(v) {
  return `${new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)} €`
}
