// ===========================================================================
// Die persönlichen Regeln als reine Funktionen (ohne Netz, ohne Datenbank).
// Jede liefert die Rohdaten; simulate.js formt daraus die Hinweise.
// ===========================================================================
import { addYears, ageOn, daysBetween } from './dates.js'

const round2 = (v) => Math.round(v * 100) / 100

// Teilt einen Gesamtbetrag nach Gewichten auf. Der letzte Posten bekommt den
// Rest, damit die Summe immer exakt stimmt (keine verlorenen Cents).
export function splitAmount(total, weights, step = 0.01) {
  const ids = Object.keys(weights).filter((id) => weights[id] > 0)
  const out = Object.fromEntries(Object.keys(weights).map((id) => [id, 0]))
  let rest = total
  ids.forEach((id, i) => {
    if (i === ids.length - 1) {
      out[id] = round2(rest)
    } else {
      const v = Math.round((total * weights[id]) / step) * step
      out[id] = round2(v)
      rest -= out[id]
    }
  })
  return out
}

// --- Rebalancing über die Sparraten -----------------------------------------
// values/target: { etfId: Wert € | Gewicht 0..1 }. Rechnet aus, wie die
// bestehende Monatsrate in den nächsten horizonMonths verteilt werden muss,
// damit die Gewichte (ohne Kursbewegung) wieder beim Soll landen. Verkäufe
// gibt es nie: übergewichtete ETFs bekommen schlimmstenfalls 0 €.
export function rebalanceProposal({ values, target, monthlyRate, thresholdPp, horizonMonths }) {
  const total = Object.values(values).reduce((s, v) => s + v, 0)
  const ids = Object.keys(target)
  const actual = Object.fromEntries(ids.map((id) => [id, total > 0 ? (values[id] || 0) / total : 0]))
  const deviationPp = Object.fromEntries(ids.map((id) => [id, (actual[id] - target[id]) * 100]))
  const needed = total > 0 && ids.some((id) => Math.abs(deviationPp[id]) > thresholdPp)
  if (!needed) return { needed: false, actual, deviationPp }

  const future = total + monthlyRate * horizonMonths
  const need = Object.fromEntries(ids.map((id) => [id, Math.max(0, target[id] * future - (values[id] || 0))]))
  const needSum = Object.values(need).reduce((s, v) => s + v, 0)
  const shares = Object.fromEntries(ids.map((id) => [id, needSum > 0 ? need[id] / needSum : target[id]]))
  // Ganze Euro sind in der App am einfachsten einzutragen.
  const rates = splitAmount(monthlyRate, shares, 1)

  // Erwartete Gewichte nach dem Zeitraum (ohne Kursbewegung).
  const after = Object.fromEntries(
    ids.map((id) => [id, ((values[id] || 0) + rates[id] * horizonMonths) / future])
  )
  return { needed: true, actual, deviationPp, rates, horizonMonths, after }
}

// --- Nachkauf-Schwellen am Index -------------------------------------------
// series: [{ date, close }] aufsteigend. buys: [{ date }] erfasste Nachkäufe.
// Allzeithoch = höchster Schluss bis heute. Der aktuelle „Abschwung“ beginnt
// am Tag des letzten Allzeithochs; jede Schwelle löst darin höchstens einmal
// aus (am ersten Tag, an dem der Abstand sie erreicht). Ein Nachkauf ab dem
// Auslösetag hakt die älteste offene Schwelle ab.
export function nachkaufStatus(series, thresholds, buys = []) {
  if (!series.length) return null
  let ath = -Infinity
  let athIdx = 0
  series.forEach((p, i) => {
    if (p.close >= ath) {
      ath = p.close
      athIdx = i
    }
  })
  const last = series[series.length - 1]
  const drawdown = (last.close / ath - 1) * 100
  const downturn = series.slice(athIdx + 1)
  const maxDrawdown = downturn.reduce((m, p) => Math.min(m, (p.close / ath - 1) * 100), 0)

  const items = thresholds.map((t) => {
    const hit = downturn.find((p) => (p.close / ath - 1) * 100 <= t.drawdown)
    return { ...t, triggered: !!hit, triggerDate: hit?.date ?? null, done: false, doneBy: null }
  })

  const sortedBuys = [...buys].filter((b) => b.date > series[athIdx].date).sort((a, b) => (a.date < b.date ? -1 : 1))
  for (const b of sortedBuys) {
    const open = items.find((t) => t.triggered && !t.done && t.triggerDate <= b.date)
    if (open) {
      open.done = true
      open.doneBy = b.date
    }
  }

  return {
    ath: round2(ath),
    athDate: series[athIdx].date,
    current: round2(last.close),
    currentDate: last.date,
    drawdownPct: drawdown,
    maxDrawdownPct: maxDrawdown,
    thresholds: items
  }
}

// --- Umstieg auf neue Gewichte ----------------------------------------------
export function umstiegStatus({ rule, depotValue, birthdate, today, currentWeights }) {
  if (!rule) return null
  const alreadySwitched = Object.keys(rule.targetWeights).every(
    (id) => Math.abs((currentWeights[id] ?? 0) - rule.targetWeights[id]) < 1e-6
  )
  const ageDate = birthdate && rule.age != null ? addYears(birthdate, rule.age) : null
  const age = birthdate ? ageOn(birthdate, today) : null
  const byValue = rule.depotValue != null && depotValue >= rule.depotValue
  const byAge = ageDate != null && today >= ageDate
  return {
    triggered: !alreadySwitched && (byValue || byAge),
    alreadySwitched,
    reason: byValue && byAge ? 'beides' : byValue ? 'depotwert' : byAge ? 'alter' : null,
    age,
    ageDate,
    daysToAge: ageDate ? daysBetween(today, ageDate) : null,
    valueTarget: rule.depotValue,
    valueProgress: rule.depotValue ? depotValue / rule.depotValue : null
  }
}

// --- Abstand des Depots zum eigenen Höchststand ----------------------------
// Bei einem Sparplan verdecken die laufenden Einzahlungen jeden Einbruch,
// wenn man nur den Depotwert mit seinem Hoch vergleicht. Deshalb wird die
// zeitgewichtete Wertentwicklung (ohne Ein-/Auszahlungen) betrachtet: ein
// Index, der sich nur durch Kursbewegungen ändert. Der Wert ist der Abstand
// dieses Index zu seinem bisherigen Höchststand.
// rows: [{ date, value, invested }] aufsteigend (Verlauf aus simulate.js).
export function depotDrawdown(rows) {
  let index = 1
  let peak = 1
  let peakDate = null
  let prev = null
  for (const r of rows) {
    if (prev && prev.value > 0) {
      const flow = r.invested - prev.invested
      index *= (r.value - flow) / prev.value
    }
    if (prev && index >= peak) {
      peak = index
      peakDate = r.date
    }
    if (!peakDate) peakDate = r.date
    prev = r
  }
  if (!prev || !(prev.value > 0)) return null
  return { peakDate, drawdownPct: (index / peak - 1) * 100, performancePct: (index - 1) * 100 }
}
