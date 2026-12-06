// ===========================================================================
// Ticker-Prüfung: passt der Yahoo-Ticker aus config/sparplan.yaml zur ISIN?
// ---------------------------------------------------------------------------
//   npm run sparplan:check-tickers -w server
//
// 1. Yahoo-Suche nach der ISIN -> welche Ticker kennt Yahoo dafür?
// 2. Zweite Quelle (onvista, ohne Login): Name, Symbol und Xetra-Kurs zur ISIN.
// 3. Vergleich des letzten Yahoo-Schlusskurses mit dem onvista-Xetra-Kurs.
//    Abweichung bis 1,5 % = OK (unterschiedliche Zeitpunkte am Abend).
// ===========================================================================
import { yahoo } from '../stocks.js'
import { loadConfig } from './config.js'
import { fetchDailyCloses } from './prices.js'

const TOLERANCE = 1.5

async function onvista(isin) {
  const res = await fetch(`https://api.onvista.de/api/v1/funds/ISIN:${isin}/snapshot`)
  if (!res.ok) throw new Error(`onvista HTTP ${res.status}`)
  const d = await res.json()
  const xetra = (d.quoteList?.list || []).find((q) => q.market?.name === 'Xetra')
  return {
    name: d.instrument?.name,
    symbol: d.instrument?.symbol,
    xetra: xetra ? { last: xetra.last, previous: xetra.previousLast, at: xetra.datetimeLast, currency: xetra.isoCurrency } : null
  }
}

const config = loadConfig()
let allOk = true
for (const e of config.etfs) {
  console.log(`\n${e.short} – ${e.isin} – Config-Ticker ${e.ticker}`)
  try {
    const s = await yahoo(`https://query1.finance.yahoo.com/v1/finance/search?q=${e.isin}&quotesCount=20&newsCount=0`)
    const found = (s.quotes || []).map((q) => `${q.symbol} (${q.exchange})`)
    console.log(`  Yahoo kennt zur ISIN: ${found.join(', ') || '–'}`)
    if (!(s.quotes || []).some((q) => q.symbol === e.ticker)) {
      console.log('  Hinweis: Yahoo-ISIN-Suche listet den Xetra-Ticker nicht – Zuordnung über onvista (Symbol + Kurs) unten')
    }
  } catch (err) {
    console.log(`  Yahoo-Suche fehlgeschlagen: ${err.message}`)
  }

  try {
    const y = await fetchDailyCloses(e.ticker, 7)
    const last = y.points[y.points.length - 1]
    const ov = await onvista(e.isin)
    console.log(`  Yahoo:   ${last?.date} Schluss ${last?.close} ${y.currency} (${y.exchange})`)
    console.log(`  onvista: ${ov.name} [${ov.symbol}] Xetra ${ov.xetra?.last} ${ov.xetra?.currency} (${ov.xetra?.at}), Vortag ${ov.xetra?.previous}`)
    const ref = [ov.xetra?.last, ov.xetra?.previous].filter(Number.isFinite)
    const diff = Math.min(...ref.map((v) => Math.abs(last.close / v - 1) * 100))
    const ok = ov.symbol === e.ticker.split('.')[0] && y.currency === 'EUR' && diff <= TOLERANCE
    console.log(`  Abweichung ${diff.toFixed(2)} % -> ${ok ? 'OK' : 'PRÜFEN'}`)
    if (!ok) allOk = false
  } catch (err) {
    allOk = false
    console.log(`  Vergleich fehlgeschlagen: ${err.message}`)
  }
}
if (config.index) {
  const y = await fetchDailyCloses(config.index.ticker, 7)
  const last = y.points[y.points.length - 1]
  console.log(`\n${config.index.name} (${config.index.ticker}): ${last?.date} Schluss ${last?.close} ${y.currency}`)
}
console.log(allOk ? '\nAlle Ticker bestätigt.' : '\nMindestens ein Ticker muss geprüft werden.')
process.exit(allOk ? 0 : 1)
