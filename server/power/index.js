// ===========================================================================
// API des Tabs „Strom“ – eingehängt unter /api/strom (server/index.js).
//
//   GET /api/strom            Auswertung (Kennzahlen, Verläufe, Kosten, Aufteilung)
//   GET /api/strom/live       nur die aktuelle Leistung (für das 10-s-Update)
//   PUT /api/strom/settings   { priceCt } Strompreis in ct/kWh speichern
// ===========================================================================
import express from 'express'
import { buildReport } from './report.js'
import { getLive, getStatus, saveSettings, startPowerSampler } from './sampler.js'

export function stromRouter() {
  const r = express.Router()

  r.get('/', (req, res) => {
    try {
      res.json(buildReport())
    } catch (err) {
      console.error('strom:', err.message)
      res.status(500).json({ error: err.message })
    }
  })

  r.get('/live', (req, res) => {
    res.json({ live: getLive(), status: getStatus() })
  })

  r.put('/settings', (req, res) => {
    const priceCt = Number(String(req.body?.priceCt ?? '').replace(',', '.'))
    if (!(priceCt >= 1 && priceCt <= 200)) return res.status(400).json({ error: 'Preis zwischen 1 und 200 ct/kWh angeben' })
    res.json(saveSettings({ priceCt: Math.round(priceCt * 100) / 100 }))
  })

  return r
}

export { startPowerSampler }
