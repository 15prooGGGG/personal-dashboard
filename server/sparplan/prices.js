// ===========================================================================
// Kursdaten für die Sparplan-Simulation: Yahoo Finance -> SQLite.
// ---------------------------------------------------------------------------
// Quelle: Yahoo-Chart-API (kostenlos, ohne Login; Session-Handling steckt in
// ../stocks.js). Gespeichert werden NUR abgeschlossene Tagesschlusskurse –
// der laufende Handelstag kommt erst nach Börsenschluss in die Datenbank.
//
// Ablauf: Beim ersten Mal die komplette Historie ab 1985 (nötig fürs
// Allzeithoch des Nasdaq-100), danach täglich nur die letzten Tage. Was
// schon in der Datenbank liegt, wird überschrieben statt dupliziert.
//
// Fällt Yahoo aus, bleibt der letzte Stand stehen, der Fehler wird geloggt
// und im Dashboard angezeigt (data.fetch). Gerechnet wird nie mit erfundenen
// Kursen – fehlende Ausführungskurse markiert simulate.js als „Kurs fehlt“.
// ===========================================================================
import { yahoo } from '../stocks.js'
import { getMeta, latestPriceDate, savePrices, setMeta } from './db.js'
import { loadConfig } from './config.js'
import { addDays, berlinToday } from './dates.js'
import { FETCH_AT_MINUTES } from './simulate.js'

function dateInTz(tsSec, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(tsSec * 1000)
  )
}

// Tagesschlüsse eines Tickers. Der Punkt für „heute“ ist während des Handels
// der aktuelle Kurs, kein Schlusskurs – er wird erst nach Handelsende übernommen.
// from: 'JJJJ-MM-TT' (ab diesem Tag) oder eine Anzahl Tage zurück. Bewusst
// period1/period2 statt range=max: bei range=max liefert Yahoo trotz
// interval=1d nur grobe (Wochen-/Monats-)Punkte.
export async function fetchDailyCloses(ticker, from) {
  const p1 =
    typeof from === 'number'
      ? Math.floor(Date.now() / 1000) - from * 86400
      : Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000)
  const p2 = Math.floor(Date.now() / 1000) + 86400
  const data = await yahoo(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${p1}&period2=${p2}&interval=1d&includePrePost=false`
  )
  const r = data.chart?.result?.[0]
  if (!r) throw new Error(data.chart?.error?.description || 'keine Daten')
  const tz = r.meta?.exchangeTimezoneName || 'UTC'
  const regularEnd = r.meta?.currentTradingPeriod?.regular?.end ?? 0
  const nowSec = Date.now() / 1000
  const todayLocal = dateInTz(nowSec, tz)
  const closes = r.indicators?.quote?.[0]?.close || []

  const byDate = new Map()
  ;(r.timestamp || []).forEach((t, i) => {
    const c = closes[i]
    if (c == null || !Number.isFinite(c) || c <= 0) return
    const date = dateInTz(t, tz)
    if (date === todayLocal && nowSec < regularEnd + 15 * 60) return // Handel läuft noch
    byDate.set(date, Math.round(c * 10000) / 10000)
  })
  return {
    currency: r.meta?.currency ?? null,
    exchange: r.meta?.fullExchangeName ?? r.meta?.exchangeName ?? null,
    points: [...byDate].map(([date, close]) => ({ date, close })).sort((a, b) => (a.date < b.date ? -1 : 1))
  }
}

// Zweite Quelle für Xetra-Schlusskurse: onvista (kostenlos, ohne Login).
// Yahoo lässt bei Xetra-ETFs immer wieder einzelne Tage aus (close = null,
// z. B. 23.11.2026) – dann hinge die Simulation tagelang am alten Stand.
// onvista liefert dieselben Xetra-Schlusskurse (bis auf den Cent identisch)
// und füllt nur die Tage auf, die bei Yahoo fehlen.
async function onvistaJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`onvista HTTP ${res.status}`)
  return res.json()
}

export async function fetchOnvistaCloses(isin, from) {
  const snap = await onvistaJson(`https://api.onvista.de/api/v1/funds/ISIN:${encodeURIComponent(isin)}/snapshot`)
  const xetra = (snap.quoteList?.list || []).find((q) => q.market?.name === 'Xetra')
  const idNotation = xetra?.market?.idNotation
  const { entityType, entityValue } = snap.instrument || {}
  if (!idNotation || !entityType || !entityValue) throw new Error('onvista: kein Xetra-Listing')
  const h = await onvistaJson(
    `https://api.onvista.de/api/v1/instruments/${entityType}/${entityValue}/eod_history?idNotation=${idNotation}&range=Y1&startDate=${from}`
  )
  if (h.isoCurrency && h.isoCurrency !== 'EUR') throw new Error(`onvista: Währung ${h.isoCurrency}`)
  // Nur abgeschlossene Handelstage: heute erst nach Xetra-Schluss (17:30) + Puffer.
  const now = berlinToday()
  const times = h.datetimeLast || []
  const closes = h.last || []
  const points = []
  times.forEach((t, i) => {
    const c = closes[i]
    if (c == null || !Number.isFinite(c) || c <= 0) return
    const date = dateInTz(t, 'Europe/Berlin')
    if (date < from) return
    if (date > now.date || (date === now.date && now.minutes < 17 * 60 + 50)) return
    points.push({ date, close: Math.round(c * 10000) / 10000 })
  })
  return points
}

// Yahoo-Kurse um fehlende Tage aus onvista ergänzen (nur Xetra-Ticker).
async function withOnvistaGaps(etf, from, yahooPoints) {
  if (!etf?.isin || !etf.ticker.endsWith('.DE')) return { points: yahooPoints, filled: 0 }
  const have = new Set(yahooPoints.map((p) => p.date))
  // Bei der Vollhistorie reicht onvista ein Jahr zum Lückenfüllen.
  const ovFrom = from < addDays(berlinToday().date, -365) ? addDays(berlinToday().date, -365) : from
  const extra = (await fetchOnvistaCloses(etf.isin, ovFrom)).filter((p) => !have.has(p.date))
  const points = [...yahooPoints, ...extra].sort((a, b) => (a.date < b.date ? -1 : 1))
  return { points, filled: extra.length }
}

// Erstabruf: komplette Historie (Allzeithoch!). Danach ab 10 Tage vor dem
// letzten gespeicherten Kurs – überschneidet sich absichtlich, damit
// nachträgliche Korrekturen der Quelle übernommen werden.
function fromFor(latest) {
  return latest ? addDays(latest, -10) : '1985-01-01'
}

let running = null

// Holt alle Ticker aus der Config. Gibt den Status zurück, der auch in der
// Datenbank landet (Dashboard zeigt ihn an).
export function refreshPrices() {
  if (running) return running
  running = (async () => {
    const config = loadConfig()
    const tickers = [...config.etfs.map((e) => e.ticker), ...(config.index ? [config.index.ticker] : [])]
    const errors = {}
    const counts = {}
    const filled = {}
    for (const ticker of tickers) {
      const from = fromFor(latestPriceDate(ticker))
      const etf = config.etfs.find((e) => e.ticker === ticker)
      let points = []
      let yahooErr = null
      try {
        points = (await fetchDailyCloses(ticker, from)).points
      } catch (err) {
        yahooErr = err
      }
      try {
        const res = await withOnvistaGaps(etf, from, points)
        points = res.points
        if (res.filled) filled[ticker] = res.filled
      } catch (err) {
        console.error(`sparplan: onvista für ${ticker} nicht erreichbar:`, err.message)
      }
      try {
        if (!points.length) throw yahooErr || new Error('leere Kursreihe')
        savePrices(ticker, points)
        counts[ticker] = points.length
        if (yahooErr) console.error(`sparplan: Yahoo für ${ticker} ausgefallen, nur onvista:`, yahooErr.message)
      } catch (err) {
        errors[ticker] = err.message
        console.error(`sparplan: Kurse für ${ticker} nicht geladen:`, err.message)
      }
    }
    const prev = getMeta('fetch') || {}
    const at = new Date().toISOString()
    const ok = Object.keys(errors).length === 0
    const status = {
      lastAttempt: at,
      lastSuccess: ok ? at : prev.lastSuccess ?? null,
      ok,
      errors,
      counts,
      filled
    }
    setMeta('fetch', status)
    return status
  })().finally(() => {
    running = null
  })
  return running
}

// Täglicher Abruf nach US-Börsenschluss (22:45 Berliner Zeit), bewusst ohne
// Cron im Container: ein Ticker alle 10 Min prüft, ob der heutige Abruf schon
// erfolgreich war. Schlägt er fehl, wird stündlich bis Mitternacht erneut
// versucht. Beim Start wird nachgeholt, wenn der letzte Erfolg > 20 h her ist.
export function startPriceScheduler() {
  const due = () => {
    const now = berlinToday()
    const st = getMeta('fetch') || {}
    const successDay = st.lastSuccess ? berlinToday(new Date(st.lastSuccess)).date : null
    const sinceAttempt = st.lastAttempt ? Date.now() - new Date(st.lastAttempt).getTime() : Infinity
    if (now.minutes >= FETCH_AT_MINUTES && successDay !== now.date && sinceAttempt > 55 * 60 * 1000) return true
    const sinceSuccess = st.lastSuccess ? Date.now() - new Date(st.lastSuccess).getTime() : Infinity
    return sinceSuccess > 20 * 3600 * 1000 && sinceAttempt > 55 * 60 * 1000
  }
  const tick = () => {
    try {
      if (due()) refreshPrices().catch((err) => console.error('sparplan refresh:', err.message))
    } catch (err) {
      console.error('sparplan scheduler:', err.message)
    }
  }
  setTimeout(tick, 5000)
  setInterval(tick, 10 * 60 * 1000).unref?.()
}
