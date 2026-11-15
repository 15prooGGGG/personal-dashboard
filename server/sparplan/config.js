// ===========================================================================
// Lädt und prüft config/sparplan.yaml.
// ---------------------------------------------------------------------------
// Die Datei wird bei jeder Anfrage neu gelesen, sobald sich ihr Zeitstempel
// geändert hat – Anpassungen wirken ohne Neustart. Ist sie fehlerhaft, gibt es
// eine klare Fehlermeldung statt stiller Standardwerte.
// ===========================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const CONFIG_PATH =
  process.env.SPARPLAN_CONFIG || path.resolve(__dirname, '../../config/sparplan.yaml')

const ISO = /^\d{4}-\d{2}-\d{2}$/

// YAML macht aus 2026-11-01 ein Date-Objekt – zurück in einen ISO-String.
function dateStr(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return v == null ? v : String(v)
}

function fail(msg) {
  throw new Error(`config/sparplan.yaml: ${msg}`)
}

// Rohdaten -> geprüfte, vollständige Konfiguration. Exportiert für die Tests.
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') fail('leer oder kein YAML-Objekt')
  const sp = raw.sparplan || {}
  const rules = raw.rules || {}

  const rate = Number(sp.rate_total)
  if (!(rate > 0)) fail('sparplan.rate_total muss eine positive Zahl sein')

  let start = dateStr(sp.start)
  if (/^\d{4}-\d{2}$/.test(start || '')) start = `${start}-01`
  if (!ISO.test(start || '')) fail('sparplan.start muss JJJJ-MM oder JJJJ-MM-TT sein')

  const day = Number(sp.execution_day ?? 1)
  if (!(Number.isInteger(day) && day >= 1 && day <= 28)) fail('sparplan.execution_day muss zwischen 1 und 28 liegen')

  const etfs = (raw.etfs || []).map((e, i) => {
    for (const k of ['id', 'name', 'isin', 'ticker']) if (!e?.[k]) fail(`etfs[${i}].${k} fehlt`)
    const weight = Number(e.weight)
    if (!(weight >= 0)) fail(`etfs[${i}].weight fehlt`)
    return {
      id: String(e.id),
      name: String(e.name),
      short: String(e.short || e.name),
      isin: String(e.isin),
      ticker: String(e.ticker),
      weight: weight / 100
    }
  })
  if (etfs.length === 0) fail('mindestens ein ETF unter etfs nötig')
  const sum = etfs.reduce((s, e) => s + e.weight, 0)
  if (Math.abs(sum - 1) > 1e-6) fail(`Gewichte ergeben ${Math.round(sum * 1000) / 10} statt 100`)

  const ids = new Set(etfs.map((e) => e.id))
  const umstiegRaw = rules.umstieg
  let umstieg = null
  if (umstiegRaw) {
    const tw = umstiegRaw.target_weights || {}
    for (const id of Object.keys(tw)) if (!ids.has(id)) fail(`rules.umstieg.target_weights: unbekannte ETF-ID "${id}"`)
    const twSum = Object.values(tw).reduce((s, v) => s + Number(v), 0)
    if (Math.abs(twSum - 100) > 1e-6) fail('rules.umstieg.target_weights müssen zusammen 100 ergeben')
    umstieg = {
      depotValue: umstiegRaw.depot_value != null ? Number(umstiegRaw.depot_value) : null,
      age: umstiegRaw.age != null ? Number(umstiegRaw.age) : null,
      targetWeights: Object.fromEntries(etfs.map((e) => [e.id, Number(tw[e.id] ?? 0) / 100]))
    }
  }

  const birthdate = dateStr(raw.person?.birthdate) || null
  if (birthdate && !ISO.test(birthdate)) fail('person.birthdate muss JJJJ-MM-TT sein')

  const inc = sp.annual_increase || {}
  const proj = raw.projection || {}

  return {
    rateTotal: rate,
    start,
    executionDay: day,
    fee: Number(sp.fee_per_order ?? 0),
    shareDecimals: Number(sp.share_decimals ?? 6),
    annualIncrease: {
      enabled: inc.enabled !== false && Number(inc.percent ?? 0) > 0,
      percent: Number(inc.percent ?? 0)
    },
    birthdate,
    etfs,
    index: raw.index?.ticker
      ? { name: String(raw.index.name || raw.index.ticker), ticker: String(raw.index.ticker) }
      : null,
    rules: {
      rebalance: {
        thresholdPp: Number(rules.rebalance?.threshold_pp ?? 5),
        horizonMonths: Math.max(1, Number(rules.rebalance?.horizon_months ?? 6))
      },
      nachkauf: (rules.nachkauf?.thresholds || [])
        .map((t) => ({ drawdown: Number(t.drawdown), title: String(t.title || `Schwelle ${t.drawdown} %`) }))
        .sort((a, b) => b.drawdown - a.drawdown),
      umstieg,
      increaseReminderMonth: Number(rules.increase_reminder_month ?? 12),
      neverSell: rules.never_sell ? { drawdown: Number(rules.never_sell.drawdown ?? -20) } : null
    },
    projection: {
      yearsDefault: Number(proj.years_default ?? 20),
      yearsMin: Number(proj.years_min ?? 5),
      yearsMax: Number(proj.years_max ?? 40),
      rates: (proj.rates || []).map(Number),
      scenarios: (proj.scenarios || []).map((s) => ({
        id: String(s.id),
        name: String(s.name),
        phases: (s.phases || []).map((p) => ({ years: p.years != null ? Number(p.years) : null, rate: Number(p.rate) }))
      }))
    },
    termine: (raw.termine || []).map((t) => ({ date: dateStr(t.date), title: String(t.title) })),
    extraHolidays: (raw.extra_holidays || []).map(dateStr)
  }
}

let cache = { mtime: 0, config: null }

export function loadConfig() {
  const stat = fs.statSync(CONFIG_PATH)
  if (cache.config && cache.mtime === stat.mtimeMs) return cache.config
  const config = normalizeConfig(YAML.parse(fs.readFileSync(CONFIG_PATH, 'utf8')))
  cache = { mtime: stat.mtimeMs, config }
  return config
}
