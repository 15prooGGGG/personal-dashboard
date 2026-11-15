// ===========================================================================
// API des Tabs „Sparplan“ – eingehängt unter /api/sparplan (server/index.js).
//
//   GET    /api/sparplan            komplette Simulation (Kennzahlen, Verlauf …)
//   POST   /api/sparplan/buys       Nachkauf erfassen { date, etfId, amount, note? }
//   DELETE /api/sparplan/buys/:id   Nachkauf löschen
//   POST   /api/sparplan/refresh    Kurse sofort neu holen
// ===========================================================================
import express from 'express'
import { loadConfig } from './config.js'
import { addBuy, deleteBuy, getBuys, getMeta, getPrices } from './db.js'
import { refreshPrices, startPriceScheduler } from './prices.js'
import { simulate } from './simulate.js'
import { berlinToday } from './dates.js'

export function buildSparplan() {
  const config = loadConfig()
  const tickers = [...config.etfs.map((e) => e.ticker), ...(config.index ? [config.index.ticker] : [])]
  const prices = Object.fromEntries(tickers.map((t) => [t, getPrices(t)]))
  return simulate({ config, prices, buys: getBuys(), now: berlinToday(), fetchStatus: getMeta('fetch') || {} })
}

export function sparplanRouter() {
  const r = express.Router()

  r.get('/', (req, res) => {
    try {
      res.json(buildSparplan())
    } catch (err) {
      console.error('sparplan:', err.message)
      res.status(500).json({ error: err.message })
    }
  })

  r.post('/buys', (req, res) => {
    try {
      const config = loadConfig()
      const { date, etfId, amount, note } = req.body || {}
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return res.status(400).json({ error: 'Datum fehlt (JJJJ-MM-TT)' })
      if (date > berlinToday().date) return res.status(400).json({ error: 'Datum liegt in der Zukunft' })
      if (!config.etfs.some((e) => e.id === etfId)) return res.status(400).json({ error: 'Unbekannter ETF' })
      const a = Number(amount)
      if (!(a > 0 && a < 1e7)) return res.status(400).json({ error: 'Betrag muss positiv sein' })
      const id = addBuy({ date, etfId, amount: Math.round(a * 100) / 100, note: String(note || '').slice(0, 200) })
      res.status(201).json({ id })
    } catch (err) {
      res.status(500).json({ error: err.message })
    }
  })

  r.delete('/buys/:id', (req, res) => {
    const ok = deleteBuy(Number(req.params.id))
    res.status(ok ? 204 : 404).end()
  })

  r.post('/refresh', async (req, res) => {
    try {
      res.json(await refreshPrices())
    } catch (err) {
      res.status(502).json({ error: err.message })
    }
  })

  return r
}

export { startPriceScheduler }
