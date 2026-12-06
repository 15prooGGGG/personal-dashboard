// ===========================================================================
// XIRR – geldgewichtete Rendite p. a. (wie Excel/LibreOffice XIRR/XINTZINSFUSS).
// ---------------------------------------------------------------------------
// flows: [{ date: 'JJJJ-MM-TT', amount }] – Einzahlungen negativ, Depotwert am
// Stichtag positiv. Gesucht ist r mit  Σ amount / (1+r)^(Tage/365) = 0.
// Newton-Verfahren mit Bisektion als Rückfall, falls Newton nicht konvergiert.
// ===========================================================================
import { daysBetween } from './dates.js'

export function xirr(flows) {
  if (flows.length < 2) return null
  if (!flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0)) return null
  const t0 = flows.reduce((m, f) => (f.date < m ? f.date : m), flows[0].date)
  const ts = flows.map((f) => ({ t: daysBetween(t0, f.date) / 365, a: f.amount }))

  const npv = (r) => ts.reduce((s, { t, a }) => s + a / Math.pow(1 + r, t), 0)
  const dnpv = (r) => ts.reduce((s, { t, a }) => s - (t * a) / Math.pow(1 + r, t + 1), 0)

  let r = 0.1
  for (let i = 0; i < 100; i++) {
    const f = npv(r)
    const d = dnpv(r)
    if (!Number.isFinite(f) || !Number.isFinite(d) || d === 0) break
    const next = r - f / d
    if (next <= -0.999999) break
    if (Math.abs(next - r) < 1e-10) return next
    r = next
  }

  // Bisektion zwischen -99,99 % und +10.000 %.
  let lo = -0.9999
  let hi = 100
  let flo = npv(lo)
  if (Math.sign(flo) === Math.sign(npv(hi))) return null
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2
    const fm = npv(mid)
    if (Math.abs(fm) < 1e-9 || hi - lo < 1e-12) return mid
    if (Math.sign(fm) === Math.sign(flo)) {
      lo = mid
      flo = fm
    } else {
      hi = mid
    }
  }
  return (lo + hi) / 2
}
