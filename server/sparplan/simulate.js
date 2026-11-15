// ===========================================================================
// Sparplan-Simulation – reiner Rechenkern ohne Netz und Datenbank.
// ---------------------------------------------------------------------------
// Eingaben: geprüfte Config, Tagesschlusskurse je Ticker, erfasste Nachkäufe,
// das heutige Datum. Ausgabe: alles, was der Tab „Sparplan“ anzeigt.
//
// Grundsätze:
//   - Pro Ausführung: Anteile = (Rate − Gebühr) / Schlusskurs am Ausführungstag.
//   - Fehlt ein Kurs für einen vergangenen Ausführungstag, wird NICHT mit
//     einem anderen Kurs gerechnet: die Ausführung gilt als „Kurs fehlt“ und
//     taucht als Warnung auf.
//   - Alle Werte vor Steuern.
// ===========================================================================
import { addDays, berlinToday, daysBetween, isTradingDay, nextTradingDay, toDate, ymd } from './dates.js'
import { xirr } from './xirr.js'
import { depotDrawdown, nachkaufStatus, rebalanceProposal, splitAmount, umstiegStatus } from './rules.js'

const round2 = (v) => Math.round(v * 100) / 100
const roundTo = (v, d) => Math.round(v * 10 ** d) / 10 ** d

// --- Raten ------------------------------------------------------------------
// Gesamtrate eines Kalenderjahres: Startjahr = Grundrate, jedes weitere Jahr
// am 1. Januar +X % auf die (auf Cent gerundete) Vorjahresrate.
export function rateForYear(config, year) {
  const startYear = Number(config.start.slice(0, 4))
  let rate = config.rateTotal
  if (!config.annualIncrease.enabled) return rate
  for (let y = startYear + 1; y <= year; y++) rate = round2(rate * (1 + config.annualIncrease.percent / 100))
  return rate
}

export function weightsOf(config) {
  return Object.fromEntries(config.etfs.map((e) => [e.id, e.weight]))
}

// --- Ausführungsplan --------------------------------------------------------
// Alle planmäßigen Ausführungen von Start bis einschließlich `until`.
export function buildSchedule(config, until) {
  const out = []
  let [y, m] = config.start.split('-').map(Number)
  const weights = weightsOf(config)
  for (let i = 0; i < 1200; i++) {
    const planned = ymd(y, m, config.executionDay)
    if (planned >= config.start) {
      const date = nextTradingDay(planned, config.extraHolidays)
      if (date > until) break
      const total = rateForYear(config, y)
      out.push({ planned, date, total, parts: splitAmount(total, weights) })
    }
    m++
    if (m > 12) {
      m = 1
      y++
    }
  }
  return out
}

// Nächste Ausführung ab einem Datum (einschließlich).
export function nextExecution(config, fromDate) {
  const horizon = addDays(fromDate, 70)
  return buildSchedule(config, horizon).find((e) => e.date >= fromDate) || null
}

// --- Kurse ------------------------------------------------------------------
function priceIndex(series = []) {
  const map = new Map(series.map((p) => [p.date, p.close]))
  return { map, series, last: series[series.length - 1] || null }
}

// Kurs für einen Ausführungstag: exakt dieser Tag. Hat die Quelle an einem
// Handelstag keinen Eintrag (Lücke), nimm den nächsten vorhandenen Schluss
// innerhalb von 5 Tagen – aber nur, wenn es danach überhaupt schon Kurse gibt.
function priceOn(idx, date) {
  if (idx.map.has(date)) return { close: idx.map.get(date), priceDate: date }
  if (!idx.last || idx.last.date <= date) return null
  const next = idx.series.find((p) => p.date > date && daysBetween(date, p.date) <= 5)
  return next ? { close: next.close, priceDate: next.date } : null
}

// Welcher Schlusskurs müsste heute schon da sein? Abgerufen wird einmal am
// Abend nach US-Börsenschluss (siehe prices.js, 22:45 Uhr) – erst danach gilt
// der heutige Schluss als fällig, für Xetra-ETFs wie für den US-Index.
export const FETCH_AT_MINUTES = 22 * 60 + 45
export function expectedLatest(kind, now = berlinToday(), extraHolidays = []) {
  const cutoff = FETCH_AT_MINUTES + 15
  let d = now.minutes >= cutoff ? now.date : addDays(now.date, -1)
  const isDay = (x) =>
    kind === 'index' ? ![0, 6].includes(toDate(x).getUTCDay()) : isTradingDay(x, extraHolidays)
  for (let i = 0; i < 10 && !isDay(d); i++) d = addDays(d, -1)
  return d
}

export function freshness(kind, latestDate, now, extraHolidays) {
  if (!latestDate) return { stale: true, latestDate: null, expected: expectedLatest(kind, now, extraHolidays) }
  const expected = expectedLatest(kind, now, extraHolidays)
  // Beim US-Index einen Tag Toleranz (US-Feiertage stehen nicht im Kalender).
  const tolerance = kind === 'index' ? 4 : 0
  return { stale: daysBetween(latestDate, expected) > tolerance, latestDate, expected }
}

// --- Hauptfunktion ----------------------------------------------------------
export function simulate({ config, prices: rawPrices, buys = [], now = berlinToday(), fetchStatus = {} }) {
  const today = now.date
  // Nur Kurse bis heute – die Simulation darf nie in die Zukunft schauen.
  const prices = Object.fromEntries(Object.entries(rawPrices).filter(([, s]) => Array.isArray(s)).map(([t, s]) => [t, s.filter((p) => p.date <= today)]))
  const etfById = Object.fromEntries(config.etfs.map((e) => [e.id, e]))
  const idx = Object.fromEntries(config.etfs.map((e) => [e.id, priceIndex(prices[e.ticker])]))
  const d = config.shareDecimals
  const warnings = []

  // 1) Transaktionen: Sparplan-Ausführungen + manuelle Nachkäufe
  const tx = []
  for (const ex of buildSchedule(config, today)) {
    for (const e of config.etfs) {
      const amount = ex.parts[e.id]
      if (!(amount > 0)) continue
      tx.push({ kind: 'sparplan', date: ex.date, planned: ex.planned, etfId: e.id, amount })
    }
  }
  for (const b of buys) {
    if (!etfById[b.etfId]) {
      warnings.push(`Nachkauf vom ${b.date} verweist auf unbekannten ETF „${b.etfId}“ und wird ignoriert.`)
      continue
    }
    tx.push({ kind: 'nachkauf', id: b.id, date: b.date, etfId: b.etfId, amount: Number(b.amount), note: b.note || '' })
  }
  tx.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === 'sparplan' ? -1 : 1))

  for (const t of tx) {
    const p = priceOn(idx[t.etfId], t.date)
    if (p) {
      const net = t.amount - config.fee
      t.status = 'ausgefuehrt'
      t.price = p.close
      t.priceDate = p.priceDate
      t.fee = config.fee
      t.shares = roundTo(net / p.close, d)
    } else {
      // Schlusskurs noch nicht fällig (heute bzw. vor dem abendlichen Abruf)
      // = ausstehend. Hätte er schon da sein müssen = fehlt, nicht einrechnen.
      t.status = t.date > expectedLatest('etf', now, config.extraHolidays) ? 'ausstehend' : 'kurs_fehlt'
      t.shares = 0
    }
    if (t.status === 'kurs_fehlt') {
      warnings.push(
        `Für ${etfById[t.etfId].short} am ${t.date} fehlt der Schlusskurs – diese Ausführung ist noch nicht eingerechnet.`
      )
    }
  }
  const done = tx.filter((t) => t.status === 'ausgefuehrt')

  // 2) Positionen je ETF
  const positions = config.etfs.map((e) => {
    const mine = done.filter((t) => t.etfId === e.id)
    const shares = roundTo(mine.reduce((s, t) => s + t.shares, 0), d)
    const invested = round2(mine.reduce((s, t) => s + t.amount, 0))
    const series = idx[e.id].series
    const last = series[series.length - 1] || null
    const prev = series[series.length - 2] || null
    const value = last ? shares * last.close : 0
    const dayChange = last && prev ? { abs: shares * (last.close - prev.close), pct: (last.close / prev.close - 1) * 100 } : null
    return {
      id: e.id,
      name: e.name,
      short: e.short,
      isin: e.isin,
      ticker: e.ticker,
      targetWeight: e.weight,
      shares,
      invested,
      avgPrice: shares > 0 ? (invested - mine.length * config.fee) / shares : null,
      price: last?.close ?? null,
      priceDate: last?.date ?? null,
      prevClose: prev?.close ?? null,
      value: round2(value),
      gain: round2(value - invested),
      gainPct: invested > 0 ? (value / invested - 1) * 100 : null,
      dayChange: dayChange && { abs: round2(dayChange.abs), pct: dayChange.pct },
      freshness: freshness('etf', last?.date ?? null, now, config.extraHolidays)
    }
  })

  const value = round2(positions.reduce((s, p) => s + p.value, 0))
  const invested = round2(positions.reduce((s, p) => s + p.invested, 0))

  // 3) Verlauf: täglicher Depotwert vs. Eingezahltes (gesamt und je ETF)
  const firstDate = done[0]?.date
  const history = []
  if (firstDate) {
    const dates = [...new Set(config.etfs.flatMap((e) => idx[e.id].series.map((p) => p.date)))]
      .filter((x) => x >= firstDate)
      .sort()
    const held = Object.fromEntries(config.etfs.map((e) => [e.id, { shares: 0, invested: 0, close: null }]))
    let ti = 0
    for (const date of dates) {
      while (ti < done.length && done[ti].date <= date) {
        const t = done[ti++]
        held[t.etfId].shares += t.shares
        held[t.etfId].invested += t.amount
      }
      const row = { date, value: 0, invested: 0, etfs: {} }
      for (const e of config.etfs) {
        const h = held[e.id]
        if (idx[e.id].map.has(date)) h.close = idx[e.id].map.get(date)
        const v = h.close != null ? h.shares * h.close : 0
        row.etfs[e.id] = { value: round2(v), invested: round2(h.invested) }
        row.value += v
        row.invested += h.invested
      }
      row.value = round2(row.value)
      row.invested = round2(row.invested)
      history.push(row)
    }
  }

  // 4) Rendite p. a. (XIRR)
  const valuationDate = positions.reduce((m, p) => (p.priceDate && p.priceDate > m ? p.priceDate : m), '') || today
  const flows = done.map((t) => ({ date: t.date, amount: -t.amount }))
  if (value > 0) flows.push({ date: valuationDate, amount: value })
  const spanDays = firstDate ? daysBetween(firstDate, valuationDate) : 0
  const xirrValue = spanDays > 0 ? xirr(flows) : null

  // 5) Gewichtung + Rebalancing
  const currentRate = rateForYear(config, Number(today.slice(0, 4)))
  const target = weightsOf(config)
  const rebalance = rebalanceProposal({
    values: Object.fromEntries(positions.map((p) => [p.id, p.value])),
    target,
    monthlyRate: currentRate,
    thresholdPp: config.rules.rebalance.thresholdPp,
    horizonMonths: config.rules.rebalance.horizonMonths
  })

  // 6) Regeln
  const indexSeries = config.index ? prices[config.index.ticker] || [] : []
  const nachkauf = config.index
    ? nachkaufStatus(indexSeries, config.rules.nachkauf, buys.map((b) => ({ date: b.date })))
    : null
  const umstieg = umstiegStatus({
    rule: config.rules.umstieg,
    depotValue: value,
    birthdate: config.birthdate,
    today,
    currentWeights: target
  })
  const drawdown = depotDrawdown(history)
  const next = nextExecution(config, addDays(today, 1))
  const nextYear = Number(today.slice(0, 4)) + 1
  const rateNextYear = rateForYear(config, nextYear)

  const label = (w) => config.etfs.map((e) => Math.round(w[e.id] * 100)).join('/')
  const hints = []

  if (nachkauf) {
    for (const t of nachkauf.thresholds) {
      if (t.triggered && !t.done) {
        hints.push({
          id: `nachkauf${t.drawdown}`,
          tone: 'action',
          title: t.title,
          detail: `${config.index.name} liegt ${fmtPct(nachkauf.drawdownPct)} unter dem Allzeithoch vom ${de(nachkauf.athDate)} (Schwelle ${t.drawdown} % am ${de(t.triggerDate)} erreicht). Einen Nachkauf erfassen hakt die Schwelle ab.`
        })
      }
    }
  }
  if (rebalance.needed) {
    hints.push({
      id: 'rebalance',
      tone: 'action',
      title: `Sparraten anpassen, um wieder auf ${label(target)} zu kommen`,
      detail:
        `Ist ${label(rebalance.actual)}. Vorschlag für die nächsten ${rebalance.horizonMonths} Monate: ` +
        config.etfs.map((e) => `${e.short} ${eur(rebalance.rates[e.id])}`).join(', ') +
        `. Danach wieder ${config.etfs.map((e) => `${eur(splitAmount(currentRate, target)[e.id])}`).join(' / ')}. Nichts verkaufen.`,
      rates: rebalance.rates
    })
  }
  if (umstieg?.triggered) {
    const newRates = splitAmount(currentRate, config.rules.umstieg.targetWeights)
    hints.push({
      id: 'umstieg',
      tone: 'action',
      title: `Zeit, auf ${label(config.rules.umstieg.targetWeights)} umzustellen`,
      detail:
        (umstieg.reason === 'alter'
          ? `Du bist ${umstieg.age}. `
          : `Depotwert ${eur(value)} hat ${eur(umstieg.valueTarget)} erreicht. `) +
        `Neue Sparraten: ${config.etfs.map((e) => `${e.short} ${eur(newRates[e.id])}`).join(', ')}. ` +
        'Danach die Gewichte in config/sparplan.yaml anpassen.',
      rates: newRates
    })
  }
  if (config.annualIncrease.enabled && Number(today.slice(5, 7)) === config.rules.increaseReminderMonth) {
    const parts = splitAmount(rateNextYear, target)
    hints.push({
      id: 'erhoehung',
      tone: 'info',
      title: `Ab 1. Januar Sparrate in der App auf ${eur(rateNextYear)} erhöhen`,
      detail: `${config.etfs.map((e) => `${e.short} ${eur(parts[e.id])}`).join(', ')} – damit Simulation und echtes Depot übereinstimmen.`
    })
  }
  if (config.rules.neverSell && drawdown && drawdown.drawdownPct <= config.rules.neverSell.drawdown) {
    hints.push({
      id: 'nie-verkaufen',
      tone: 'calm',
      title: 'Rückgänge sind eingeplant. Sparplan läuft weiter.',
      detail: `Die Wertentwicklung des Depots liegt ${fmtPct(drawdown.drawdownPct)} unter ihrem Höchststand vom ${de(drawdown.peakDate)} (ohne Einzahlungen gerechnet).`
    })
  }

  // 7) Datenstand
  const indexFresh = config.index ? freshness('index', indexSeries[indexSeries.length - 1]?.date ?? null, now) : null
  const stale = positions.some((p) => p.freshness.stale) || !!indexFresh?.stale

  return {
    asOf: valuationDate,
    today,
    beforeTax: true,
    config: {
      rateTotal: config.rateTotal,
      currentRate,
      rateNextYear,
      start: config.start,
      executionDay: config.executionDay,
      fee: config.fee,
      annualIncrease: config.annualIncrease,
      etfs: config.etfs.map((e) => ({ id: e.id, short: e.short, name: e.name, isin: e.isin, ticker: e.ticker, weight: e.weight })),
      index: config.index,
      projection: config.projection
    },
    kpis: {
      value,
      invested,
      gain: round2(value - invested),
      gainPct: invested > 0 ? (value / invested - 1) * 100 : null,
      xirr: xirrValue,
      xirrDays: spanDays,
      next: next && { date: next.date, amount: next.total, parts: next.parts },
      indexDrawdown: nachkauf && { pct: nachkauf.drawdownPct, ath: nachkauf.ath, athDate: nachkauf.athDate, current: nachkauf.current, currentDate: nachkauf.currentDate }
    },
    hints,
    positions,
    weights: {
      target,
      actual: rebalance.actual,
      deviationPp: rebalance.deviationPp,
      thresholdPp: config.rules.rebalance.thresholdPp
    },
    rebalance,
    rules: { nachkauf, umstieg, depotDrawdown: drawdown },
    transactions: tx.map((t) => ({
      kind: t.kind,
      id: t.id ?? null,
      date: t.date,
      planned: t.planned ?? null,
      etfId: t.etfId,
      etf: etfById[t.etfId].short,
      amount: t.amount,
      price: t.price ?? null,
      priceDate: t.priceDate ?? null,
      shares: t.shares,
      status: t.status,
      note: t.note ?? ''
    })),
    history,
    termine: config.termine
      .map((t) => ({ ...t, days: daysBetween(today, t.date) }))
      .filter((t) => t.days >= 0)
      .sort((a, b) => a.days - b.days),
    data: {
      stale,
      index: indexFresh,
      fetch: fetchStatus
    },
    warnings
  }
}

// Kleine Formatierer für die Hinweistexte (deutsch).
function eur(v) {
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(v)
}
function fmtPct(v) {
  return new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(v)) + ' %'
}
function de(isoDate) {
  const [y, m, d] = isoDate.split('-')
  return `${d}.${m}.${y}`
}
