// Tests der Sparplan-Simulation – ohne Internet, mit festem Kursdatensatz
// (fixtures/prices.json). Ausführen: npm test -w server
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from './config.js'
import { nextTradingDay, isTradingDay, easterSunday } from './dates.js'
import { buildSchedule, rateForYear, simulate } from './simulate.js'
import { xirr } from './xirr.js'
import { nachkaufStatus, rebalanceProposal, splitAmount, umstiegStatus } from './rules.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/prices.json'), 'utf8'))
const close = (ticker, date) => FIXTURE[ticker].find((p) => p.date === date).close

function makeConfig(overrides = {}) {
  const { sparplan = {}, rules = {}, ...rest } = overrides
  return normalizeConfig({
    sparplan: {
      rate_total: 200,
      start: '2025-11',
      execution_day: 1,
      fee_per_order: 0,
      share_decimals: 6,
      annual_increase: { enabled: true, percent: 10 },
      ...sparplan
    },
    person: { birthdate: '2009-06-06' },
    etfs: [
      { id: 'a', name: 'ETF A', short: 'A', isin: 'XX0000000001', ticker: 'ETFA.DE', weight: 60 },
      { id: 'b', name: 'ETF B', short: 'B', isin: 'XX0000000002', ticker: 'ETFB.DE', weight: 40 }
    ],
    rules: {
      rebalance: { threshold_pp: 5, horizon_months: 6 },
      nachkauf: { thresholds: [{ drawdown: -20, title: 'S1' }, { drawdown: -30, title: 'S2' }] },
      umstieg: { depot_value: 10000, age: 25, target_weights: { a: 50, b: 50 } },
      increase_reminder_month: 12,
      never_sell: { drawdown: -20 },
      ...rules
    },
    ...rest
  })
}
const at = (date, minutes = 23 * 60 + 30) => ({ date, minutes })

// --- Anteilsberechnung ------------------------------------------------------
test('Anteile = Rate / Schlusskurs am Ausführungstag, 6 Nachkommastellen', () => {
  const config = makeConfig({ sparplan: { annual_increase: { enabled: false } } })
  const r = simulate({ config, prices: FIXTURE, now: at('2025-11-20') })
  const [a, b] = ['a', 'b'].map((id) => r.transactions.find((t) => t.etfId === id))
  assert.equal(a.date, '2025-11-03')
  assert.equal(a.price, close('ETFA.DE', '2025-11-03'))
  assert.equal(a.shares, Math.round((120 / a.price) * 1e6) / 1e6)
  assert.equal(b.shares, 8) // 80 € / 10 €
  assert.equal(r.kpis.invested, 200)
  // Depotwert = Anteile × letzter Kurs
  const last = FIXTURE['ETFA.DE'].filter((p) => p.date <= '2025-11-20').at(-1).close
  const lastA = r.positions.find((p) => p.id === 'a')
  assert.ok(Math.abs(lastA.value - a.shares * lastA.price) < 0.01)
  assert.ok(lastA.price >= last - 1e-9)
})

test('Ordergebühr wird von der Rate abgezogen, zählt aber zur Einzahlung', () => {
  const config = makeConfig({ sparplan: { fee_per_order: 1, annual_increase: { enabled: false } } })
  const r = simulate({ config, prices: FIXTURE, now: at('2025-11-20') })
  const b = r.transactions.find((t) => t.etfId === 'b')
  assert.equal(b.shares, 7.9) // (80 − 1) / 10
  assert.equal(r.kpis.invested, 200)
})

// --- Wochenend- und Feiertagsverschiebung ----------------------------------
test('Wochenende und Xetra-Feiertage schieben auf den nächsten Handelstag', () => {
  assert.equal(easterSunday(2026), '2026-04-05')
  assert.equal(nextTradingDay('2026-11-01'), '2026-11-02') // Sonntag -> Montag
  assert.equal(nextTradingDay('2026-02-01'), '2026-02-02') // Sonntag
  assert.equal(nextTradingDay('2027-01-01'), '2027-01-04') // Neujahr (Fr) -> Montag
  assert.equal(nextTradingDay('2026-04-03'), '2026-04-07') // Karfreitag + Ostermontag
  assert.equal(nextTradingDay('2026-05-01'), '2026-05-04') // 1. Mai (Fr)
  assert.equal(nextTradingDay('2026-12-24'), '2026-12-28') // Heiligabend bis 2. Weihnachtstag
  assert.equal(nextTradingDay('2026-12-15'), '2026-12-15') // Dienstag bleibt
  assert.equal(isTradingDay('2026-06-04', ['2026-06-04']), false) // Extra-Feiertag aus der Config

  const s = buildSchedule(makeConfig({ sparplan: { start: '2026-01', execution_day: 1 } }), '2026-05-31')
  assert.deepEqual(
    s.map((e) => e.date),
    ['2026-01-02', '2026-02-02', '2026-03-02', '2026-04-01', '2026-05-04']
  )
  const s15 = buildSchedule(makeConfig({ sparplan: { start: '2026-02', execution_day: 15 } }), '2026-03-31')
  assert.deepEqual(s15.map((e) => e.date), ['2026-02-16', '2026-03-16']) // 15.02. ist Sonntag
})

// --- Jährliche Erhöhung -----------------------------------------------------
test('Gesamtrate steigt am 1. Januar um 10 %, Aufteilung bleibt 60/40', () => {
  const config = makeConfig()
  assert.equal(rateForYear(config, 2025), 200)
  assert.equal(rateForYear(config, 2026), 220)
  assert.equal(rateForYear(config, 2027), 242)
  assert.equal(rateForYear(config, 2028), 266.2)

  const s = buildSchedule(config, '2027-02-28')
  assert.deepEqual(s.map((e) => e.total), [200, 200, ...Array(12).fill(220), 242, 242])
  assert.deepEqual(s.at(-1).parts, { a: 145.2, b: 96.8 })
  for (const e of s) assert.equal(Math.round((e.parts.a + e.parts.b) * 100) / 100, e.total)

  const off = makeConfig({ sparplan: { annual_increase: { enabled: false, percent: 10 } } })
  assert.equal(rateForYear(off, 2030), 200)
})

test('Einzahlungen = Summe aller Raten inklusive Erhöhungen', () => {
  const r = simulate({ config: makeConfig(), prices: FIXTURE, now: at('2026-12-30') })
  // Nov + Dez 2025 à 200 €, 2026: 12 × 220 €
  assert.equal(r.kpis.invested, 2 * 200 + 12 * 220)
  assert.equal(r.transactions.filter((t) => t.status === 'ausgefuehrt').length, 28)
  assert.equal(r.history.at(-1).invested, r.kpis.invested)
})

// --- Fehlende Kurse -----------------------------------------------------------
test('Fehlt der Schlusskurs, wird nicht mit einem falschen Kurs gerechnet', () => {
  const prices = { ...FIXTURE, 'ETFB.DE': FIXTURE['ETFB.DE'].filter((p) => p.date < '2026-03-01') }
  const r = simulate({ config: makeConfig(), prices, now: at('2026-03-20') })
  const march = r.transactions.filter((t) => t.date === '2026-03-02')
  assert.equal(march.find((t) => t.etfId === 'a').status, 'ausgefuehrt')
  assert.equal(march.find((t) => t.etfId === 'b').status, 'kurs_fehlt')
  assert.equal(march.find((t) => t.etfId === 'b').shares, 0)
  assert.ok(r.warnings.some((w) => w.includes('fehlt der Schlusskurs')))
  assert.equal(r.positions.find((p) => p.id === 'b').freshness.stale, true)
  assert.equal(r.data.stale, true)
})

test('Ausführung von heute ist vor dem Abendabruf „ausstehend“', () => {
  const prices = { ...FIXTURE, 'ETFA.DE': FIXTURE['ETFA.DE'].filter((p) => p.date < '2026-03-02') }
  const r = simulate({ config: makeConfig(), prices, now: at('2026-03-02', 12 * 60) })
  const t = r.transactions.find((x) => x.date === '2026-03-02' && x.etfId === 'a')
  assert.equal(t.status, 'ausstehend')
  assert.equal(r.warnings.length, 0)
})

// --- XIRR -------------------------------------------------------------------
test('XIRR entspricht der Excel-Referenz', () => {
  // Beispiel aus der Excel-Dokumentation zu XINTZINSFUSS: 37,34 %
  const r = xirr([
    { date: '2008-01-01', amount: -10000 },
    { date: '2008-03-01', amount: 2750 },
    { date: '2008-10-30', amount: 4250 },
    { date: '2009-02-15', amount: 3250 },
    { date: '2009-04-01', amount: 2750 }
  ])
  assert.ok(Math.abs(r - 0.373362535) < 1e-6, String(r))
  // Ein Jahr (365 Tage), +10 %
  assert.ok(Math.abs(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }]) - 0.1) < 1e-9)
  // Verlust
  assert.ok(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 800 }]) < -0.19)
  assert.equal(xirr([{ date: '2025-01-01', amount: -1000 }]), null)
})

test('XIRR in der Simulation berücksichtigt Nachkäufe', () => {
  const now = at('2026-12-30')
  const ohne = simulate({ config: makeConfig(), prices: FIXTURE, now })
  const mit = simulate({
    config: makeConfig(),
    prices: FIXTURE,
    now,
    buys: [{ id: 1, date: '2026-06-01', etfId: 'a', amount: 500 }]
  })
  assert.equal(mit.kpis.invested, ohne.kpis.invested + 500)
  assert.ok(mit.kpis.xirr > 0 && ohne.kpis.xirr > 0)
  assert.notEqual(mit.kpis.xirr, ohne.kpis.xirr)
  const nk = mit.transactions.find((t) => t.kind === 'nachkauf')
  assert.equal(nk.shares, Math.round((500 / close('ETFA.DE', '2026-06-01')) * 1e6) / 1e6)
})

// --- Rebalancing --------------------------------------------------------------
test('Rebalancing-Vorschlag verteilt nur die Sparrate um, nie Verkauf', () => {
  const p = rebalanceProposal({
    values: { a: 800, b: 200 },
    target: { a: 0.6, b: 0.4 },
    monthlyRate: 200,
    thresholdPp: 5,
    horizonMonths: 6
  })
  assert.equal(p.needed, true)
  assert.ok(Math.abs(p.deviationPp.a - 20) < 1e-9)
  // Zukunft 2.200 €: A braucht 520 €, B 680 € -> 200 € im Verhältnis 520:680
  assert.deepEqual(p.rates, { a: 87, b: 113 })
  assert.equal(p.rates.a + p.rates.b, 200)
  assert.ok(Math.abs(p.after.a - 0.6) < 0.01)

  // Extrem übergewichtet: übergewichteter ETF bekommt 0 €, kein negativer Betrag
  const x = rebalanceProposal({ values: { a: 5000, b: 0 }, target: { a: 0.6, b: 0.4 }, monthlyRate: 200, thresholdPp: 5, horizonMonths: 6 })
  assert.deepEqual(x.rates, { a: 0, b: 200 })

  // Innerhalb der Schwelle: kein Vorschlag
  const ok = rebalanceProposal({ values: { a: 640, b: 360 }, target: { a: 0.6, b: 0.4 }, monthlyRate: 200, thresholdPp: 5, horizonMonths: 6 })
  assert.equal(ok.needed, false)
})

test('splitAmount verliert keine Cents', () => {
  assert.deepEqual(splitAmount(266.2, { a: 0.6, b: 0.4 }), { a: 159.72, b: 106.48 })
  const three = splitAmount(100, { a: 1 / 3, b: 1 / 3, c: 1 / 3 })
  assert.equal(Math.round((three.a + three.b + three.c) * 100), 10000)
})

// --- Nachkauf-Schwellen -------------------------------------------------------
const series = (closes, start = '2026-01-05') => {
  const out = []
  let d = start
  for (const c of closes) {
    out.push({ date: d, close: c })
    d = nextTradingDay(new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10))
  }
  return out
}
const TH = [
  { drawdown: -20, title: 'S1' },
  { drawdown: -30, title: 'S2' }
]

test('Nachkauf-Schwellen lösen bei −20 % und −30 % aus, je einmal pro Abschwung', () => {
  //                ATH  −18%  −20,9% −10%  −22%  −31%
  const s = series([100, 110, 90, 87, 99, 85.8, 76])
  const st = nachkaufStatus(s, TH)
  assert.equal(st.ath, 110)
  assert.equal(st.athDate, s[1].date)
  const [s1, s2] = st.thresholds
  assert.equal(s1.triggered, true)
  assert.equal(s1.triggerDate, s[3].date) // erster Tag ≤ −20 %, nicht der zweite Einbruch
  assert.equal(s2.triggered, true)
  assert.equal(s2.triggerDate, s[6].date)
  assert.ok(st.drawdownPct < -30)
})

test('Ein erfasster Nachkauf hakt genau eine Schwelle ab', () => {
  const s = series([100, 110, 87, 80, 76])
  const st = nachkaufStatus(s, TH, [{ date: s[3].date }])
  assert.equal(st.thresholds[0].done, true)
  assert.equal(st.thresholds[1].done, false)
  // Nachkauf VOR dem Auslösen zählt nicht
  const early = nachkaufStatus(s, TH, [{ date: s[1].date }])
  assert.equal(early.thresholds[0].done, false)
})

test('Neues Allzeithoch setzt die Schwellen zurück', () => {
  const s = series([100, 110, 85, 75, 112, 105])
  const st = nachkaufStatus(s, TH, [{ date: s[2].date }])
  assert.equal(st.ath, 112)
  assert.ok(st.thresholds.every((t) => !t.triggered && !t.done))

  // Neuer Abschwung: Schwelle 1 löst erneut aus; der alte Nachkauf hakt sie NICHT ab
  const again = series([100, 110, 85, 75, 112, 105, 89])
  const st2 = nachkaufStatus(again, TH, [{ date: again[2].date }])
  assert.equal(st2.thresholds[0].triggered, true)
  assert.equal(st2.thresholds[0].triggerDate, again[6].date)
  assert.equal(st2.thresholds[0].done, false)
})

test('Nachkauf-Hinweis erscheint im Dashboard und verschwindet nach Nachkauf', () => {
  const idx = series([100, 110, 87, 86])
  const prices = { ...FIXTURE, '^NDX': idx }
  const config = makeConfig({ index: { name: 'Nasdaq-100', ticker: '^NDX' } })
  const now = at(idx.at(-1).date)
  const r = simulate({ config, prices, now })
  assert.ok(r.hints.some((h) => h.id === 'nachkauf-20'))
  const r2 = simulate({ config, prices, now, buys: [{ id: 1, date: idx.at(-1).date, etfId: 'a', amount: 100 }] })
  assert.ok(!r2.hints.some((h) => h.id.startsWith('nachkauf')))
})

// --- Umstiegsregel ------------------------------------------------------------
test('Umstieg bei 10.000 € Depotwert oder mit 25 – was zuerst eintritt', () => {
  const rule = makeConfig().rules.umstieg
  const w = { a: 0.6, b: 0.4 }
  const base = { rule, birthdate: '2009-06-06', currentWeights: w }
  assert.equal(umstiegStatus({ ...base, depotValue: 9999.99, today: '2030-01-01' }).triggered, false)
  const v = umstiegStatus({ ...base, depotValue: 10000, today: '2030-01-01' })
  assert.equal(v.triggered, true)
  assert.equal(v.reason, 'depotwert')
  assert.equal(umstiegStatus({ ...base, depotValue: 500, today: '2034-06-05' }).triggered, false)
  const a = umstiegStatus({ ...base, depotValue: 500, today: '2034-06-06' })
  assert.equal(a.triggered, true)
  assert.equal(a.reason, 'alter')
  assert.equal(a.age, 25)
  // Schon umgestellt (Gewichte in der Config = Ziel) -> kein Hinweis mehr
  assert.equal(umstiegStatus({ ...base, currentWeights: { a: 0.5, b: 0.5 }, depotValue: 20000, today: '2035-01-01' }).triggered, false)
})

test('Umstiegs-Hinweis nennt die neuen Sparraten', () => {
  const config = makeConfig({ rules: { umstieg: { depot_value: 1000, age: 25, target_weights: { a: 50, b: 50 } } } })
  const r = simulate({ config, prices: FIXTURE, now: at('2026-06-10') })
  const h = r.hints.find((x) => x.id === 'umstieg')
  assert.ok(h, 'Hinweis fehlt')
  assert.equal(h.title, 'Zeit, auf 50/50 umzustellen')
  assert.deepEqual(h.rates, { a: 110, b: 110 }) // 220 € in 2026
})

// --- Weitere Hinweise ---------------------------------------------------------
test('Dezember-Erinnerung an die Erhöhung', () => {
  const r = simulate({ config: makeConfig(), prices: FIXTURE, now: at('2026-12-05') })
  const h = r.hints.find((x) => x.id === 'erhoehung')
  assert.equal(h.title.replace(/\u00a0/g, ' '), 'Ab 1. Januar Sparrate in der App auf 242,00 € erhöhen')
  const nov = simulate({ config: makeConfig(), prices: FIXTURE, now: at('2026-11-05') })
  assert.ok(!nov.hints.some((x) => x.id === 'erhoehung'))
})

test('Nie-verkaufen-Hinweis ab 20 % unter dem Depot-Höchststand', () => {
  const crash = FIXTURE['ETFA.DE'].map((p) => ({ ...p, close: p.date >= '2026-02-01' ? p.close * 0.5 : p.close }))
  const r = simulate({ config: makeConfig(), prices: { ...FIXTURE, 'ETFA.DE': crash }, now: at('2026-02-10') })
  assert.ok(r.hints.some((h) => h.id === 'nie-verkaufen'))
  // trotz der neuen Rate am 02.02. (die den Depotwert stützt) erkannt
  assert.ok(r.rules.depotDrawdown.drawdownPct < -20)
  const calm = simulate({ config: makeConfig(), prices: FIXTURE, now: at('2026-02-10') })
  assert.ok(!calm.hints.some((h) => h.id === 'nie-verkaufen'))
  assert.equal(calm.rules.depotDrawdown.drawdownPct, 0)
})

test('Config: Gewichte müssen 100 ergeben', () => {
  assert.throws(
    () => normalizeConfig({ sparplan: { rate_total: 200, start: '2026-11' }, etfs: [{ id: 'a', name: 'A', isin: 'X', ticker: 'T', weight: 70 }] }),
    /Gewichte ergeben 70/
  )
})
