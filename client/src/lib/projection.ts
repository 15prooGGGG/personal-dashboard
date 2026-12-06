// Hochrechnung des Sparplans (Tab „Sparplan“). Monatlich verzinst, Einzahlung
// jeweils am Monatsende, optional +X % Sparrate zu jedem 1. Januar.
// Startwert ist der aktuelle Depotwert – Annahmen, keine Prognose.

export interface Phase {
  years: number | null
  rate: number
}
export interface Scenario {
  id: string
  name: string
  phases: Phase[]
}
export interface ProjectionPoint {
  year: number
  invested: number
  [scenarioId: string]: number
}

// Rendite p. a. im Jahr i (0-basiert) eines Szenarios.
function rateInYear(phases: Phase[], i: number): number {
  let acc = 0
  for (const p of phases) {
    if (p.years == null) return p.rate
    if (i < acc + p.years) return p.rate
    acc += p.years
  }
  return phases.at(-1)?.rate ?? 0
}

export function project({
  startValue,
  startInvested,
  monthly,
  years,
  increasePct,
  scenarios,
  startMonth,
  startYear
}: {
  startValue: number
  startInvested: number
  monthly: number
  years: number
  increasePct: number | null
  scenarios: Scenario[]
  startMonth: number // 1–12, aktueller Monat
  startYear: number
}): ProjectionPoint[] {
  const values: Record<string, number> = Object.fromEntries(scenarios.map((s) => [s.id, startValue]))
  let invested = startInvested
  let rate = monthly
  const out: ProjectionPoint[] = [{ year: startYear, invested, ...values }]
  for (let m = 1; m <= years * 12; m++) {
    const calMonth = ((startMonth - 1 + m) % 12) + 1
    if (calMonth === 1 && increasePct) rate = Math.round(rate * (1 + increasePct / 100) * 100) / 100
    const yearIdx = Math.floor((m - 1) / 12)
    for (const s of scenarios) {
      const r = rateInYear(s.phases, yearIdx) / 100
      const rm = Math.pow(1 + r, 1 / 12) - 1
      values[s.id] = values[s.id] * (1 + rm) + rate
    }
    invested += rate
    if (m % 12 === 0) out.push({ year: startYear + m / 12, invested, ...values })
  }
  return out
}
