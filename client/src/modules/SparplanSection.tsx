import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Area,
  ComposedChart,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Cell
} from 'recharts'
import type { TooltipProps } from 'recharts'
import PageSection from '../components/PageSection.tsx'
import CountUp from '../components/CountUp.tsx'
import { SavingsIcon } from '../components/icons.tsx'
import { useApi } from '../lib/useApi.ts'
import { project } from '../lib/projection.ts'
import type { Scenario } from '../lib/projection.ts'

// --- Typen der API (/api/sparplan) -------------------------------------------
interface Etf {
  id: string
  short: string
  name: string
  isin: string
  ticker: string
  weight: number
}
interface Position {
  id: string
  name: string
  short: string
  isin: string
  ticker: string
  targetWeight: number
  shares: number
  invested: number
  avgPrice: number | null
  price: number | null
  priceDate: string | null
  value: number
  gain: number
  gainPct: number | null
  dayChange: { abs: number; pct: number } | null
  freshness: { stale: boolean; latestDate: string | null; expected: string }
}
interface Tx {
  kind: 'sparplan' | 'nachkauf'
  id: number | null
  date: string
  planned: string | null
  etfId: string
  etf: string
  amount: number
  price: number | null
  priceDate: string | null
  shares: number
  status: 'ausgefuehrt' | 'ausstehend' | 'kurs_fehlt'
  note: string
}
interface Hint {
  id: string
  tone: 'action' | 'info' | 'calm'
  title: string
  detail: string
}
interface HistoryRow {
  date: string
  value: number
  invested: number
  etfs: Record<string, { value: number; invested: number }>
}
interface SparplanData {
  asOf: string
  today: string
  config: {
    rateTotal: number
    currentRate: number
    rateNextYear: number
    start: string
    executionDay: number
    fee: number
    annualIncrease: { enabled: boolean; percent: number }
    etfs: Etf[]
    index: { name: string; ticker: string } | null
    projection: { yearsDefault: number; yearsMin: number; yearsMax: number; rates: number[]; scenarios: Scenario[] }
  }
  kpis: {
    value: number
    invested: number
    gain: number
    gainPct: number | null
    xirr: number | null
    xirrDays: number
    next: { date: string; amount: number; parts: Record<string, number> } | null
    indexDrawdown: { pct: number; ath: number; athDate: string; current: number; currentDate: string } | null
  }
  hints: Hint[]
  positions: Position[]
  weights: { target: Record<string, number>; actual: Record<string, number>; deviationPp: Record<string, number>; thresholdPp: number }
  rules: {
    umstieg: { triggered: boolean; ageDate: string | null; daysToAge: number | null; valueTarget: number | null; valueProgress: number | null } | null
  }
  transactions: Tx[]
  history: HistoryRow[]
  termine: { date: string; title: string; days: number }[]
  data: {
    stale: boolean
    index: { stale: boolean; latestDate: string | null } | null
    fetch: { lastAttempt?: string; lastSuccess?: string | null; ok?: boolean; errors?: Record<string, string> }
  }
  warnings: string[]
}

// --- Formate (immer deutsch, immer mit Cents) --------------------------------
const nf2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const eur = (v: number) => `${nf2.format(v)} €`
const eurSigned = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf2.format(Math.abs(v))} €`
const pct = (v: number, digits = 2) =>
  `${v > 0 ? '+' : v < 0 ? '−' : ''}${new Intl.NumberFormat('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(v))} %`
const pctPlain = (v: number) => `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(v)} %`
const shares = (v: number) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: 6, maximumFractionDigits: 6 }).format(v)
const price = (v: number) => `${new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(v)} €`
const de = (iso: string) => {
  const [y, m, d] = iso.split('-')
  return `${d}.${m}.${y}`
}
const deShort = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: '2-digit' })
const axisEur = (v: number) =>
  Math.abs(v) >= 10000 ? `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(v / 1000)}k` : new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(v)
const tone = (v: number | null | undefined) => (v == null ? '' : v >= 0 ? 'up' : 'down')

// Feste Farben je ETF-Position (Reihenfolge der Config).
const ETF_COLORS = ['var(--accent)', 'var(--amber)', 'var(--good)', 'var(--butter)']

// --- Kopfbereich -------------------------------------------------------------
function Kpis({ d }: { d: SparplanData }) {
  const k = d.kpis
  const xirrOk = k.xirr != null && k.xirrDays >= 90
  return (
    <div className="tiles sp-tiles bento__full">
      <div className="tile sp-tile">
        <div className="tile__label">Depotwert</div>
        <div className="tile__value"><CountUp value={k.value} format={eur} /></div>
        <div className="sp-tile__meta">Stand {de(d.asOf)}</div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Eingezahlt</div>
        <div className="tile__value"><CountUp value={k.invested} format={eur} /></div>
        <div className="sp-tile__meta">seit {de(d.config.start)}</div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Gewinn</div>
        <div className={`tile__value ${tone(k.gain)}`}><CountUp value={k.gain} format={eurSigned} /></div>
        <div className={`tile__delta ${tone(k.gainPct)}`}>{k.gainPct != null ? pct(k.gainPct) : '–'}</div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Rendite p. a. (XIRR)</div>
        <div className={`tile__value ${xirrOk ? tone(k.xirr) : ''}`}>{k.xirr != null ? pct(k.xirr * 100, 1) : '–'}</div>
        <div className="sp-tile__meta">
          {xirrOk ? 'geldgewichtet' : `erst ${k.xirrDays} Tage – hochgerechnet, wenig aussagekräftig`}
        </div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Nächste Ausführung</div>
        <div className="tile__value">{k.next ? eur(k.next.amount) : '–'}</div>
        <div className="sp-tile__meta">{k.next ? de(k.next.date) : ''}</div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">{d.config.index?.name ?? 'Index'} zum Allzeithoch</div>
        <div className={`tile__value ${k.indexDrawdown && k.indexDrawdown.pct < -0.05 ? 'down' : ''}`}>
          {k.indexDrawdown ? pct(k.indexDrawdown.pct, 1) : '–'}
        </div>
        <div className="sp-tile__meta">
          {k.indexDrawdown ? `ATH ${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(k.indexDrawdown.ath)} Pkt. am ${de(k.indexDrawdown.athDate)}` : ''}
        </div>
      </div>
    </div>
  )
}

function Hints({ hints }: { hints: Hint[] }) {
  if (!hints.length) return null
  return (
    <div className="sp-hints bento__full" role="status">
      {hints.map((h) => (
        <article key={h.id} className={`card sp-hint is-${h.tone}`}>
          <h3 className="sp-hint__title">{h.title}</h3>
          <p className="sp-hint__detail">{h.detail}</p>
        </article>
      ))}
    </div>
  )
}

function DataStatus({ d, onRefresh, busy }: { d: SparplanData; onRefresh: () => void; busy: boolean }) {
  const errors = Object.entries(d.data.fetch.errors || {})
  const stalePos = d.positions.filter((p) => p.freshness.stale)
  if (!d.data.stale && !errors.length && !d.warnings.length) return null
  return (
    <article className="card sp-stale bento__full" role="alert">
      <div className="sp-stale__text">
        <strong>Kurse veraltet oder unvollständig.</strong>
        {stalePos.map((p) => (
          <span key={p.id}> {p.short}: letzter Kurs vom {p.priceDate ? de(p.priceDate) : '–'}.</span>
        ))}
        {d.data.index?.stale && <span> {d.config.index?.name}: letzter Stand {d.data.index.latestDate ? de(d.data.index.latestDate) : '–'}.</span>}
        {errors.length > 0 && <span> Letzter Abruf fehlgeschlagen ({errors.map(([t, e]) => `${t}: ${e}`).join('; ')}).</span>}
        {d.warnings.map((w) => (
          <span key={w} className="sp-stale__warn">{w}</span>
        ))}
      </div>
      <button className="btn btn--sm btn--ghost" onClick={onRefresh} disabled={busy}>
        {busy ? 'Lädt …' : 'Erneut abrufen'}
      </button>
    </article>
  )
}

// --- Verlauf -----------------------------------------------------------------
function HistoryChart({ d }: { d: SparplanData }) {
  const [mode, setMode] = useState<'total' | 'etf'>('total')
  const rows = useMemo(
    () =>
      d.history.map((r) => {
        const o: Record<string, number | string> = { date: r.date, value: r.value, invested: r.invested }
        for (const e of d.config.etfs) {
          o[`v_${e.id}`] = r.etfs[e.id]?.value ?? 0
          o[`i_${e.id}`] = r.etfs[e.id]?.invested ?? 0
        }
        return o
      }),
    [d]
  )
  const buys = d.transactions.filter((t) => t.kind === 'nachkauf' && t.status === 'ausgefuehrt')

  function Tip({ active, payload, label }: TooltipProps<number, string>) {
    if (!active || !payload?.length) return null
    const row = payload[0].payload as Record<string, number>
    return (
      <div className="tip">
        <div className="tip__d">{de(String(label))}</div>
        {mode === 'total' ? (
          <>
            <div className="tip__v">{eur(row.value)}</div>
            <div className="tip__d">eingezahlt {eur(row.invested)}</div>
          </>
        ) : (
          d.config.etfs.map((e) => (
            <div key={e.id} className="tip__d">
              {e.short}: {eur(row[`v_${e.id}`])} / eingezahlt {eur(row[`i_${e.id}`])}
            </div>
          ))
        )}
      </div>
    )
  }

  return (
    <article className="card bento__wide">
      <div className="card__head">
        <h3 className="card__title">Depotwert vs. eingezahlt</h3>
        <div className="seg" role="group" aria-label="Ansicht">
          {(
            [
              ['total', 'Gesamt'],
              ['etf', 'Pro ETF']
            ] as const
          ).map(([k, l]) => (
            <button key={k} className={mode === k ? 'is-active' : ''} onClick={() => setMode(k)} aria-pressed={mode === k}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {rows.length < 2 ? (
        <div className="chart-empty">Der Verlauf erscheint nach den ersten Handelstagen.</div>
      ) : (
        <div className="chart sp-chart">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ top: 8, right: 6, bottom: 0, left: 0 }}>
              <defs>
                <pattern id="hatch-sparplan" width="8" height="8" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
                  <rect width="8" height="8" style={{ fill: 'var(--hatch-bg)' }} />
                  <line x1="0" y1="0" x2="0" y2="8" style={{ stroke: 'var(--hatch-line)' }} strokeWidth="3" />
                </pattern>
              </defs>
              <XAxis dataKey="date" tickFormatter={(v) => deShort(String(v))} tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} minTickGap={40} dy={4} />
              <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => axisEur(v as number)} />
              <Tooltip content={<Tip />} cursor={{ stroke: 'var(--line-strong)', strokeDasharray: '3 3' }} />
              {/* Recharts 2 findet Linien nur als direkte Kinder bzw. in Arrays –
                  NICHT in Fragmenten. Deshalb hier Arrays statt <>…</>. */}
              {mode === 'total'
                ? [
                    <Area key="value" type="monotone" dataKey="value" stroke="var(--accent-deep)" strokeWidth={2} fill="url(#hatch-sparplan)" isAnimationActive={false} dot={rows.length <= 14 ? { r: 2.5, fill: 'var(--accent-deep)', strokeWidth: 0 } : false} />,
                    <Line key="invested" type="stepAfter" dataKey="invested" stroke="var(--muted)" strokeDasharray="4 4" strokeWidth={1.5} dot={false} isAnimationActive={false} />,
                    ...buys.map((b) => {
                      const row = rows.find((r) => r.date >= b.date)
                      return row ? (
                        <ReferenceDot key={`buy${b.id}`} x={row.date as string} y={row.value as number} r={5} fill="var(--amber)" stroke="var(--surface)" strokeWidth={2} />
                      ) : null
                    })
                  ]
                : d.config.etfs.flatMap((e, i) => [
                    <Line key={`v${e.id}`} type="monotone" dataKey={`v_${e.id}`} stroke={ETF_COLORS[i % ETF_COLORS.length]} strokeWidth={2} dot={false} isAnimationActive={false} />,
                    <Line key={`i${e.id}`} type="stepAfter" dataKey={`i_${e.id}`} stroke={ETF_COLORS[i % ETF_COLORS.length]} strokeOpacity={0.55} strokeDasharray="4 4" strokeWidth={1.25} dot={false} isAnimationActive={false} />
                  ])}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      <ul className="sp-legend">
        {mode === 'total' ? (
          <>
            <li><span className="sp-swatch is-hatch" /> Depotwert</li>
            <li><span className="sp-swatch is-dash" /> Eingezahlt</li>
            {buys.length > 0 && <li><span className="sp-swatch is-dot" /> Nachkauf</li>}
          </>
        ) : (
          d.config.etfs.map((e, i) => (
            <li key={e.id}>
              <span className="sp-swatch" style={{ background: ETF_COLORS[i % ETF_COLORS.length] }} /> {e.short} (gestrichelt: eingezahlt)
            </li>
          ))
        )}
      </ul>
    </article>
  )
}

// --- Gewichtung ----------------------------------------------------------------
function WeightsCard({ d }: { d: SparplanData }) {
  const etfs = d.config.etfs
  const target = etfs.map((e, i) => ({ name: e.short, value: d.weights.target[e.id], i }))
  const hasValue = d.kpis.value > 0
  const actual = etfs.map((e, i) => ({ name: e.short, value: hasValue ? d.weights.actual[e.id] : d.weights.target[e.id], i }))
  return (
    <article className="card">
      <div className="card__head">
        <h3 className="card__title">Gewichtung</h3>
        <span className="sec__note">außen Ist · innen Soll</span>
      </div>
      <div className="sp-donut">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={target} dataKey="value" innerRadius="38%" outerRadius="54%" startAngle={90} endAngle={-270} stroke="var(--surface)" strokeWidth={2} isAnimationActive={false}>
              {target.map((t) => (
                <Cell key={t.name} fill={ETF_COLORS[t.i % ETF_COLORS.length]} fillOpacity={0.35} />
              ))}
            </Pie>
            <Pie data={actual} dataKey="value" innerRadius="60%" outerRadius="86%" startAngle={90} endAngle={-270} stroke="var(--surface)" strokeWidth={2} isAnimationActive={false}>
              {actual.map((t) => (
                <Cell key={t.name} fill={ETF_COLORS[t.i % ETF_COLORS.length]} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="rows sp-wrows">
        {etfs.map((e, i) => {
          const dev = d.weights.deviationPp[e.id]
          const off = Math.abs(dev) > d.weights.thresholdPp
          return (
            <li key={e.id} className="row sp-wrow">
              <span className="sp-swatch" style={{ background: ETF_COLORS[i % ETF_COLORS.length] }} />
              <span className="row__title">{e.short}</span>
              <span className="num">{hasValue ? pctPlain(d.weights.actual[e.id] * 100) : '–'}</span>
              <span className="row__meta num">Soll {pctPlain(d.weights.target[e.id] * 100)}</span>
              <span className={`num sp-dev ${off ? 'is-off' : ''}`}>{hasValue ? `${dev >= 0 ? '+' : '−'}${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(Math.abs(dev))} Pp.` : ''}</span>
            </li>
          )
        })}
      </ul>
    </article>
  )
}

// --- ETF-Karten ------------------------------------------------------------------
function EtfCards({ d }: { d: SparplanData }) {
  return (
    <>
      {d.positions.map((p, i) => (
        <article key={p.id} className="card sp-etf">
          <div className="card__head">
            <h3 className="card__title">
              <span className="sp-swatch" style={{ background: ETF_COLORS[i % ETF_COLORS.length] }} /> {p.short}
            </h3>
            {p.dayChange && <span className={`delta ${tone(p.dayChange.pct)}`}>{pct(p.dayChange.pct)}</span>}
          </div>
          <div className="sp-etf__name">{p.name}</div>
          <div className="sp-etf__isin">ISIN {p.isin} · Ticker {p.ticker}</div>
          <dl className="sp-facts">
            <div><dt>Anteile</dt><dd className="num">{shares(p.shares)}</dd></div>
            <div><dt>Einstand</dt><dd className="num">{p.avgPrice != null ? price(p.avgPrice) : '–'}</dd></div>
            <div><dt>Eingezahlt</dt><dd className="num">{eur(p.invested)}</dd></div>
            <div><dt>Aktueller Wert</dt><dd className="num">{eur(p.value)}</dd></div>
            <div><dt>Gewinn</dt><dd className={`num ${tone(p.gain)}`}>{eurSigned(p.gain)}{p.gainPct != null ? ` (${pct(p.gainPct)})` : ''}</dd></div>
            <div><dt>Heute</dt><dd className={`num ${tone(p.dayChange?.abs)}`}>{p.dayChange ? eurSigned(p.dayChange.abs) : '–'}</dd></div>
          </dl>
          <div className={`sp-etf__price ${p.freshness.stale ? 'is-stale' : ''}`}>
            Kurs {p.price != null ? price(p.price) : '–'} · Schluss {p.priceDate ? de(p.priceDate) : '–'}
            {p.freshness.stale && ' · veraltet'}
          </div>
        </article>
      ))}
    </>
  )
}

// --- Termine + Umstieg -----------------------------------------------------------
function TermineCard({ d }: { d: SparplanData }) {
  const u = d.rules.umstieg
  return (
    <article className="card">
      <div className="card__head">
        <h3 className="card__title">Termine</h3>
      </div>
      {d.termine.length === 0 ? (
        <div className="state">Keine anstehenden Termine.</div>
      ) : (
        <ul className="rows">
          {d.termine.map((t) => (
            <li key={t.date + t.title} className="row sp-termin">
              <span className="sp-termin__count">{t.days === 0 ? 'heute' : t.days === 1 ? 'morgen' : `in ${t.days} Tagen`}</span>
              <span>
                <span className="row__title">{t.title}</span>
                <span className="row__meta">{de(t.date)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {u && !u.triggered && (
        <div className="sp-umstieg">
          <div className="row__meta">Umstieg auf neue Gewichte – was zuerst eintritt</div>
          {u.valueTarget != null && u.valueProgress != null && (
            <>
              <div className="sp-bar" aria-hidden><span style={{ width: `${Math.min(100, u.valueProgress * 100)}%` }} /></div>
              <div className="row__meta num">{eur(d.kpis.value)} von {eur(u.valueTarget)}</div>
            </>
          )}
          {u.ageDate && u.daysToAge != null && (
            <div className="row__meta">oder am {de(u.ageDate)} (in {new Intl.NumberFormat('de-DE').format(u.daysToAge)} Tagen)</div>
          )}
        </div>
      )}
    </article>
  )
}

// --- Hochrechnung ------------------------------------------------------------------
function ProjectionCard({ d }: { d: SparplanData }) {
  const p = d.config.projection
  const rateOptions = [...new Set([...p.rates, d.config.currentRate])].sort((a, b) => a - b)
  const [years, setYears] = useState(p.yearsDefault)
  const [rate, setRate] = useState(d.config.currentRate)
  const [increase, setIncrease] = useState(d.config.annualIncrease.enabled)
  const [yy, mm] = d.today.split('-').map(Number)

  const points = useMemo(
    () =>
      project({
        startValue: d.kpis.value,
        startInvested: d.kpis.invested,
        monthly: rate,
        years,
        increasePct: increase ? d.config.annualIncrease.percent : null,
        scenarios: p.scenarios,
        startMonth: mm,
        startYear: yy
      }),
    [d, rate, years, increase, p.scenarios, mm, yy]
  )
  const last = points.at(-1)!
  const colors = ['var(--accent-deep)', 'var(--good)', 'var(--down)']

  function Tip({ active, payload, label }: TooltipProps<number, string>) {
    if (!active || !payload?.length) return null
    const row = payload[0].payload as Record<string, number>
    return (
      <div className="tip">
        <div className="tip__d">{label}</div>
        {p.scenarios.map((s) => (
          <div key={s.id} className="tip__d">{s.name}: {eur(row[s.id])}</div>
        ))}
        <div className="tip__d">eingezahlt {eur(row.invested)}</div>
      </div>
    )
  }

  return (
    <article className="card bento__full">
      <div className="card__head">
        <h3 className="card__title">Hochrechnung</h3>
        <span className="sp-badge">Annahmen, keine Prognose</span>
      </div>
      <div className="sp-proj__controls">
        <label className="sp-field sp-field--range">
          <span>Laufzeit: <strong className="num">{years} Jahre</strong> (bis {yy + years})</span>
          <input type="range" min={p.yearsMin} max={p.yearsMax} value={years} onChange={(e) => setYears(Number(e.target.value))} />
        </label>
        <label className="sp-field">
          <span>Sparrate / Monat</span>
          <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
            {rateOptions.map((r) => (
              <option key={r} value={r}>
                {eur(r)}{r === d.config.currentRate ? ' (aktuell)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="sp-check">
          <input type="checkbox" checked={increase} onChange={(e) => setIncrease(e.target.checked)} />
          <span>jährlich +{d.config.annualIncrease.percent} %</span>
        </label>
      </div>
      <div className="sp-proj__results">
        {p.scenarios.map((s, i) => (
          <div key={s.id} className="sp-proj__result">
            <div className="tile__label">
              <span className="sp-swatch" style={{ background: colors[i % colors.length] }} /> {s.name}
            </div>
            <div className="tile__value num">{eur(last[s.id])}</div>
            <div className="sp-tile__meta">
              {s.phases.map((ph) => `${pct(ph.rate, 1)} p. a.${ph.years ? ` für ${ph.years} J.` : ''}`).join(', danach ')}
            </div>
          </div>
        ))}
        <div className="sp-proj__result">
          <div className="tile__label"><span className="sp-swatch is-dash" /> Eingezahlt</div>
          <div className="tile__value num">{eur(last.invested)}</div>
          <div className="sp-tile__meta">Start: {eur(d.kpis.value)} Depotwert</div>
        </div>
      </div>
      <div className="chart sp-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 8, right: 6, bottom: 0, left: 0 }}>
            <XAxis dataKey="year" tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} minTickGap={24} dy={4} />
            <YAxis tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => axisEur(v as number)} />
            <Tooltip content={<Tip />} cursor={{ stroke: 'var(--line-strong)', strokeDasharray: '3 3' }} />
            {p.scenarios.map((s, i) => (
              <Line key={s.id} type="monotone" dataKey={s.id} stroke={colors[i % colors.length]} strokeWidth={2} dot={false} isAnimationActive={false} />
            ))}
            <Line type="monotone" dataKey="invested" stroke="var(--muted)" strokeDasharray="4 4" strokeWidth={1.5} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="sl-disclaimer">
        Vor Steuern, ohne Kosten und Inflation. Konstante Renditen sind eine Vereinfachung – echte Kurse schwanken stark.
      </p>
    </article>
  )
}

// --- Ausführungen + Nachkauf erfassen -------------------------------------------
const STATUS: Record<Tx['status'], string> = { ausgefuehrt: '', ausstehend: 'ausstehend', kurs_fehlt: 'Kurs fehlt' }

function TransactionsCard({ d, reload }: { d: SparplanData; reload: () => void }) {
  const [date, setDate] = useState(d.today)
  const [etfId, setEtfId] = useState(d.config.etfs[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const rows = [...d.transactions].reverse()

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const a = Number(amount.replace(/\./g, '').replace(',', '.'))
    if (!(a > 0)) return setError('Betrag fehlt.')
    setBusy(true)
    try {
      const res = await fetch('/api/sparplan/buys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, etfId, amount: a, note })
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Speichern fehlgeschlagen')
      setAmount('')
      setNote('')
      reload()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: number) {
    if (!window.confirm('Diesen Nachkauf löschen?')) return
    await fetch(`/api/sparplan/buys/${id}`, { method: 'DELETE' })
    reload()
  }

  return (
    <article className="card bento__full">
      <div className="card__head">
        <h3 className="card__title">Ausführungen und Nachkäufe</h3>
        <span className="sec__note">{d.transactions.filter((t) => t.status === 'ausgefuehrt').length} ausgeführt</span>
      </div>

      <form className="sp-buy" onSubmit={submit}>
        <span className="sp-buy__label">Nachkauf erfassen</span>
        <input type="date" value={date} max={d.today} onChange={(e) => setDate(e.target.value)} aria-label="Datum" required />
        <select value={etfId} onChange={(e) => setEtfId(e.target.value)} aria-label="ETF">
          {d.config.etfs.map((e) => (
            <option key={e.id} value={e.id}>{e.short}</option>
          ))}
        </select>
        <input inputMode="decimal" placeholder="Betrag €" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Betrag in Euro" required />
        <input placeholder="Notiz (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Notiz" />
        <button className="btn btn--sm" type="submit" disabled={busy}>{busy ? 'Speichert …' : 'Speichern'}</button>
      </form>
      {error && <p className="todohint" role="alert">{error}</p>}

      <div className="sp-table-wrap">
        <table className="sp-table">
          <thead>
            <tr>
              <th>Datum</th>
              <th>ETF</th>
              <th className="r">Betrag</th>
              <th className="r">Kurs</th>
              <th className="r">Anteile</th>
              <th>Art</th>
              <th aria-label="Aktionen" />
            </tr>
          </thead>
          <tbody>
            {rows.map((t, i) => (
              <tr key={`${t.kind}${t.id ?? ''}${t.date}${t.etfId}${i}`} className={t.status !== 'ausgefuehrt' ? 'is-open' : ''}>
                <td className="num">{de(t.date)}</td>
                <td>{t.etf}</td>
                <td className="r num">{eur(t.amount)}</td>
                <td className="r num">{t.price != null ? price(t.price) : '–'}</td>
                <td className="r num">{t.status === 'ausgefuehrt' ? shares(t.shares) : '–'}</td>
                <td>
                  <span className={`sp-kind is-${t.kind}`}>{t.kind === 'sparplan' ? 'Sparplan' : 'Nachkauf'}</span>
                  {STATUS[t.status] && <span className={`sp-status is-${t.status}`}>{STATUS[t.status]}</span>}
                  {t.note && <span className="row__meta"> {t.note}</span>}
                </td>
                <td>
                  {t.kind === 'nachkauf' && t.id != null && (
                    <button className="todo__del sp-del" onClick={() => remove(t.id!)} aria-label="Nachkauf löschen">×</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="todohint">
        Sparplan ab {de(d.config.start)} am {d.config.executionDay}. jedes Monats (Wochenende/Feiertag: nächster Handelstag),
        Gebühr {eur(d.config.fee)} pro Order. Bruchstücke auf 6 Nachkommastellen. Ein erfasster Nachkauf hakt eine
        erreichte Nachkauf-Schwelle ab.
      </p>
    </article>
  )
}

// --- Seite ---------------------------------------------------------------------------
export default function SparplanSection() {
  const { data, loading, error, reload } = useApi<SparplanData>('/api/sparplan', 5 * 60 * 1000)
  const [busy, setBusy] = useState(false)

  async function refresh() {
    setBusy(true)
    try {
      await fetch('/api/sparplan/refresh', { method: 'POST' })
      await reload()
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return (
      <PageSection title="Sparplan" icon={SavingsIcon}>
        <div className="card">
          <div className="state">{loading ? 'Lädt …' : error}</div>
        </div>
      </PageSection>
    )
  }

  return (
    <PageSection title="Sparplan" icon={SavingsIcon} note={`Simulation · vor Steuern · Kurse vom ${de(data.asOf)}`}>
      <div className="bento sp">
        <Hints hints={data.hints} />
        <DataStatus d={data} onRefresh={refresh} busy={busy} />
        <Kpis d={data} />
        <HistoryChart d={data} />
        <WeightsCard d={data} />
        <EtfCards d={data} />
        <TermineCard d={data} />
        <ProjectionCard d={data} />
        <TransactionsCard d={data} reload={reload} />
        <p className="sl-disclaimer bento__full">
          Alle Werte vor Steuern. Simulation mit echten Schlusskursen (Yahoo Finance, Xetra in EUR) – keine Verbindung zu
          Trade Republic, die echten Ausführungskurse können leicht abweichen. Kurse werden täglich nach US-Börsenschluss
          aktualisiert.{' '}
          <button className="card__link sp-refresh" onClick={refresh} disabled={busy}>
            {busy ? 'Aktualisiert …' : 'Jetzt aktualisieren'}
          </button>
        </p>
      </div>
    </PageSection>
  )
}
