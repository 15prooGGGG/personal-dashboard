import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Area, AreaChart, Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { TooltipProps } from 'recharts'
import PageSection from '../components/PageSection.tsx'
import CountUp from '../components/CountUp.tsx'
import { BoltIcon } from '../components/icons.tsx'
import { useApi } from '../lib/useApi.ts'

// --- Typen der API (/api/strom) -------------------------------------------------
interface Live {
  at: string
  wallW: number
  dcW: number
  pkgW: number
  restW: number
  displayW: number
  lossW: number
  util: number | null
  onAc: boolean | null
  src: 'modell' | 'akku'
}
interface Status {
  running: boolean
  rapl: boolean
  cgroups: boolean
  hostSnapshotAgeS: number | null
  since?: string | null
  measuredHours?: number
}
interface Component {
  key: 'pkg' | 'rest' | 'display' | 'loss'
  label: string
  how: string
  kwh: number
  eur: number
  share: number
}
interface Group {
  key: string
  label: string
  share: number
  eur: number
  monthEur: number
  monthKwh: number
  avgW: number | null
  cpuS: number
  count?: number
}
interface Breakdown {
  kwh: number
  eur: number
  hours: number
  components: Component[]
  groups: Group[]
}
interface Hint {
  id: string
  tone: 'action' | 'info' | 'calm'
  title: string
  detail: string
}
interface StromData {
  asOf: string
  live: Live | null
  status: Status
  settings: {
    priceCt: number
    priceIsDefault: boolean
    efficiency: number
    restW: number
    restSource: 'kalibriert' | 'schaetzung'
    calibratedAt: string | null
    idlePkgW: number
    idleLearnedAt: string | null
  }
  kpis: {
    today: { kwh: number; eur: number; hours: number }
    yesterday: { kwh: number; eur: number; hours: number }
    month: { label: string; kwh: number; eur: number; coverage: number; projectedKwh: number | null; projectedEur: number | null }
    year: { projectedKwh: number | null; projectedEur: number | null }
    perDay: { kwh: number | null; eur: number | null }
    avgW: number | null
    avgBasisHours: number
  }
  series: {
    day: { t: number; w: number | null }[]
    week: { t: number; w: number }[]
    days: { date: string; kwh: number; eur: number; hours: number }[]
  }
  months: { month: string; kwh: number; eur: number; avgW: number | null; coverage: number; projectedEur: number | null }[]
  breakdown: Record<RangeKey, Breakdown>
  battery: {
    status: string | null
    capacityPct: number | null
    healthPct: number | null
    energyFullWh: number | null
    energyDesignWh: number | null
    cycles: number | null
    onAc: boolean | null
    conservationMode: boolean | null
  } | null
  hints: Hint[]
}
type RangeKey = 'today' | '7d' | '30d' | 'month'

// --- Formate --------------------------------------------------------------------
const nf = (min: number, max = min) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: min, maximumFractionDigits: max })
const nf0 = nf(0)
const nf1 = nf(1)
const nf2 = nf(2)
const watt = (v: number) => `${nf1.format(v)} W`
const eur = (v: number) => `${nf2.format(v)} €`
const kwh = (v: number) => `${(v < 10 ? nf2 : nf1).format(v)} kWh`
const pctOf = (v: number) => `${v < 0.1 && v > 0 ? nf1.format(v * 100) : nf0.format(v * 100)} %`
const deDate = (iso: string) => {
  const [y, m, d] = iso.split('-')
  return `${d}.${m}.${y}`
}
const dayShort = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })
const clock = (t: number) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
const dayClock = (t: number) => new Date(t).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' })
const monthName = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })
}

const COMPONENT_COLORS: Record<Component['key'], string> = {
  pkg: 'var(--accent)',
  rest: 'var(--accent-deep)',
  display: 'var(--butter)',
  loss: 'var(--amber)'
}
const RANGES: [RangeKey, string][] = [
  ['today', 'Heute'],
  ['7d', '7 Tage'],
  ['30d', '30 Tage'],
  ['month', 'Monat']
]

// --- Hinweise + Status ------------------------------------------------------------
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

function StatusBanner({ s }: { s: Status }) {
  const problems: string[] = []
  if (!s.rapl) problems.push('Der Energiezähler des Prozessors ist nicht lesbar – im Container fehlt der Mount /host/powercap (docker-compose.yml).')
  if (s.rapl && !s.cgroups) problems.push('Die CPU-Zeit je Dienst ist nicht lesbar (Mount /host/cgroup fehlt) – Aufschlüsselung nach Diensten aus.')
  if (s.rapl && (s.hostSnapshotAgeS == null || s.hostSnapshotAgeS > 600))
    problems.push('Der Host-Helfer (scripts/power-host-snapshot.py, Cron jede Minute) liefert keine Daten – Containernamen und die LXD-VM fehlen in der Aufschlüsselung.')
  if (!problems.length) return null
  return (
    <article className="card sp-stale bento__full" role="alert">
      <div className="sp-stale__text">
        <strong>Messung eingeschränkt.</strong>
        {problems.map((p) => (
          <span key={p} className="sp-stale__warn">{p}</span>
        ))}
      </div>
    </article>
  )
}

// --- Kennzahlen ----------------------------------------------------------------------
function Kpis({ d, live }: { d: StromData; live: Live | null }) {
  const k = d.kpis
  return (
    <div className="tiles sp-tiles bento__full">
      <div className="tile sp-tile st-now">
        <div className="tile__label">
          <span className={`st-pulse ${live ? 'is-on' : ''}`} aria-hidden /> Jetzt
        </div>
        <div className="tile__value"><CountUp value={live?.wallW} format={watt} /></div>
        <div className="sp-tile__meta">
          {live ? `${live.onAc === false ? 'Akkubetrieb' : 'am Netzteil'}${live.util != null ? ` · CPU ${nf0.format(live.util * 100)} %` : ''}` : 'keine Messung'}
        </div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Heute</div>
        <div className="tile__value"><CountUp value={k.today.eur} format={eur} /></div>
        <div className="sp-tile__meta">{kwh(k.today.kwh)}{k.yesterday.hours > 0 ? ` · gestern ${eur(k.yesterday.eur)}` : ''}</div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">{k.month.label}</div>
        <div className="tile__value"><CountUp value={k.month.projectedEur} format={eur} /></div>
        <div className="sp-tile__meta">
          hochgerechnet · bisher gemessen {eur(k.month.eur)}
        </div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Pro Jahr</div>
        <div className="tile__value"><CountUp value={k.year.projectedEur} format={eur} /></div>
        <div className="sp-tile__meta">{k.year.projectedKwh != null ? `≈ ${nf0.format(k.year.projectedKwh)} kWh` : ''}</div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Ø Leistung</div>
        <div className="tile__value"><CountUp value={k.avgW} format={watt} /></div>
        <div className="sp-tile__meta">
          {k.avgBasisHours >= 24 * 6.5 ? 'letzte 7 Tage' : `aus ${k.avgBasisHours >= 1 ? `${nf0.format(k.avgBasisHours)} h` : `${nf0.format(k.avgBasisHours * 60)} min`} Messung`}
        </div>
      </div>
      <div className="tile sp-tile">
        <div className="tile__label">Pro Tag</div>
        <div className="tile__value"><CountUp value={k.perDay.eur} format={(v) => `${nf0.format(v * 100)} ct`} /></div>
        <div className="sp-tile__meta">{k.perDay.kwh != null ? `${kwh(k.perDay.kwh)} bei ${nf2.format(d.settings.priceCt / 100)} €/kWh` : ''}</div>
      </div>
    </div>
  )
}

// --- Verlauf ---------------------------------------------------------------------------
function HistoryCard({ d }: { d: StromData }) {
  const [mode, setMode] = useState<'day' | 'week' | 'days'>('day')
  const avg = d.kpis.avgW

  function TipW({ active, payload }: TooltipProps<number, string>) {
    if (!active || !payload?.length) return null
    const row = payload[0].payload as { t: number; w: number }
    return (
      <div className="tip">
        <div className="tip__d">{mode === 'day' ? clock(row.t) : dayClock(row.t)}</div>
        <div className="tip__v">{watt(row.w)}</div>
      </div>
    )
  }
  function TipDay({ active, payload }: TooltipProps<number, string>) {
    if (!active || !payload?.length) return null
    const row = payload[0].payload as StromData['series']['days'][number]
    return (
      <div className="tip">
        <div className="tip__d">{deDate(row.date)}{row.hours < 23.5 ? ` · ${nf0.format(row.hours)} h gemessen` : ''}</div>
        <div className="tip__v">{eur(row.eur)}</div>
        <div className="tip__d">{kwh(row.kwh)}</div>
      </div>
    )
  }

  const series = mode === 'day' ? d.series.day : d.series.week
  const enough = mode === 'days' ? d.series.days.length >= 1 : series.length >= 2

  return (
    <article className="card bento__wide">
      <div className="card__head">
        <h3 className="card__title">Verlauf</h3>
        <div className="seg" role="group" aria-label="Zeitraum">
          {(
            [
              ['day', '24 Std.'],
              ['week', '7 Tage'],
              ['days', '30 Tage']
            ] as const
          ).map(([k, l]) => (
            <button key={k} className={mode === k ? 'is-active' : ''} onClick={() => setMode(k)} aria-pressed={mode === k}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {!enough ? (
        <div className="chart-empty">Der Verlauf füllt sich, sobald ein paar Messwerte da sind.</div>
      ) : mode === 'days' ? (
        <div className="chart sp-chart">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={d.series.days} margin={{ top: 8, right: 6, bottom: 0, left: 0 }}>
              <XAxis dataKey="date" tickFormatter={(v) => dayShort(String(v))} tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} minTickGap={18} dy={4} />
              <YAxis tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => `${nf0.format((v as number) * 100)} ct`} />
              <Tooltip content={<TipDay />} cursor={{ fill: 'var(--surface-2)' }} />
              <Bar dataKey="eur" radius={[5, 5, 0, 0]} isAnimationActive={false} maxBarSize={28}>
                {d.series.days.map((row) => (
                  <Cell key={row.date} fill="var(--accent)" fillOpacity={row.hours < 23.5 ? 0.4 : 1} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="chart sp-chart">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series} margin={{ top: 8, right: 6, bottom: 0, left: 0 }}>
              <defs>
                <pattern id="hatch-strom" width="8" height="8" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
                  <rect width="8" height="8" style={{ fill: 'var(--hatch-bg)' }} />
                  <line x1="0" y1="0" x2="0" y2="8" style={{ stroke: 'var(--hatch-line)' }} strokeWidth="3" />
                </pattern>
              </defs>
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                tickFormatter={(v) => (mode === 'day' ? clock(v as number) : new Date(v as number).toLocaleDateString('de-DE', { weekday: 'short' }))}
                tick={{ fontSize: 11, fill: 'var(--muted)' }}
                axisLine={false}
                tickLine={false}
                minTickGap={36}
                dy={4}
              />
              <YAxis domain={[0, 'auto']} tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} width={40} tickFormatter={(v) => `${nf0.format(v as number)} W`} />
              <Tooltip content={<TipW />} cursor={{ stroke: 'var(--line-strong)', strokeDasharray: '3 3' }} />
              <Area type="monotone" dataKey="w" stroke="var(--accent-deep)" strokeWidth={2} fill="url(#hatch-strom)" isAnimationActive={false} connectNulls={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="st-foot">
        {mode === 'days'
          ? 'Kosten je Tag. Helle Balken: Tag nicht vollständig gemessen.'
          : `Leistung an der Steckdose${avg != null ? `, Ø ${watt(avg)}` : ''}.`}
      </p>
    </article>
  )
}

// --- Jetzt im Detail ----------------------------------------------------------------------
function LiveCard({ live, d }: { live: Live | null; d: StromData }) {
  if (!live) {
    return (
      <article className="card">
        <div className="card__head">
          <h3 className="card__title">Gerade jetzt</h3>
        </div>
        <div className="state">Keine Live-Messung.</div>
      </article>
    )
  }
  const parts: { key: Component['key']; label: string; w: number; how: string }[] = [
    { key: 'pkg', label: 'Prozessor & Grafik', w: live.pkgW, how: 'gemessen' },
    { key: 'rest', label: 'RAM, SSD, WLAN, Board', w: live.restW, how: live.src === 'akku' ? 'Akku-Messung' : d.settings.restSource === 'kalibriert' ? 'geeicht' : 'geschätzt' },
    { key: 'display', label: 'Bildschirm', w: live.displayW, how: 'geschätzt' },
    { key: 'loss', label: 'Netzteil-Verluste', w: live.lossW, how: `${nf0.format(d.settings.efficiency * 100)} % Wirkungsgrad` }
  ].filter((p) => p.w > 0.005 || p.key === 'pkg') as typeof parts
  const total = live.wallW || 1
  return (
    <article className="card">
      <div className="card__head">
        <h3 className="card__title">Gerade jetzt</h3>
        <span className="sec__note">{clock(new Date(live.at).getTime())} Uhr</span>
      </div>
      <div className="st-live">
        <span className="st-live__value"><CountUp value={live.wallW} format={watt} /></span>
        <span className="st-live__unit">an der Steckdose</span>
      </div>
      <div className="st-stack" aria-hidden>
        {parts.map((p) => (
          <span key={p.key} style={{ width: `${(p.w / total) * 100}%`, background: COMPONENT_COLORS[p.key] }} />
        ))}
      </div>
      <ul className="rows st-parts">
        {parts.map((p) => (
          <li key={p.key} className="row st-part">
            <span className="sp-swatch" style={{ background: COMPONENT_COLORS[p.key] }} />
            <span className="st-part__label">
              {p.label}
              <span className="row__meta">{p.how}</span>
            </span>
            <span className="num st-part__w">{watt(p.w)}</span>
          </li>
        ))}
      </ul>
    </article>
  )
}

// --- Aufschlüsselung ------------------------------------------------------------------------
function BreakdownCard({ d }: { d: StromData }) {
  const [range, setRange] = useState<RangeKey>('7d')
  const b = d.breakdown[range]
  const maxShare = useMemo(() => Math.max(0.0001, ...b.groups.map((g) => g.share)), [b])
  const rangeLabel = RANGES.find(([k]) => k === range)?.[1] ?? ''
  return (
    <article className="card bento__full">
      <div className="card__head">
        <h3 className="card__title">Wohin der Strom geht</h3>
        <div className="seg" role="group" aria-label="Zeitraum">
          {RANGES.map(([k, l]) => (
            <button key={k} className={range === k ? 'is-active' : ''} onClick={() => setRange(k)} aria-pressed={range === k}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {b.hours < 1 / 120 ? (
        <div className="chart-empty">Für diesen Zeitraum gibt es noch keine Messwerte.</div>
      ) : (
        <>
          <div className="st-sum">
            <span className="num st-sum__eur">{eur(b.eur)}</span>
            <span className="row__meta">
              {kwh(b.kwh)} in {b.hours >= 48 ? `${nf0.format(b.hours / 24)} Tagen` : `${nf1.format(b.hours)} Std.`} gemessen ({rangeLabel})
            </span>
          </div>
          <div className="st-split">
            <section>
              <h4 className="st-sub">Nach Hardware</h4>
              <div className="st-stack" aria-hidden>
                {b.components.map((c) => (
                  <span key={c.key} style={{ width: `${c.share * 100}%`, background: COMPONENT_COLORS[c.key] }} />
                ))}
              </div>
              <ul className="rows st-parts">
                {b.components.map((c) => (
                  <li key={c.key} className="row st-part">
                    <span className="sp-swatch" style={{ background: COMPONENT_COLORS[c.key] }} />
                    <span className="st-part__label">
                      {c.label}
                      <span className="row__meta">{c.how}</span>
                    </span>
                    <span className="num st-part__pct">{pctOf(c.share)}</span>
                    <span className="num st-part__w">{eur(c.eur)}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section>
              <h4 className="st-sub">Nach Diensten <span className="row__meta">· € pro Monat hochgerechnet</span></h4>
              {b.groups.length === 0 ? (
                <div className="state">Noch keine Daten je Dienst.</div>
              ) : (
                <ul className="st-groups">
                  {b.groups.map((g) => (
                    <li key={g.key} className={`st-group ${g.key === 'base' ? 'is-base' : g.key === 'kernel' || g.key === 'other' ? 'is-muted' : ''}`}>
                      <span className="st-group__label" title={g.count ? `${g.count} kleine Dienste` : undefined}>
                        {g.label}
                      </span>
                      <span className="num st-group__pct">{pctOf(g.share)}</span>
                      <span className="num st-group__eur">{eur(g.monthEur)}</span>
                      <span className="st-group__bar" aria-hidden>
                        <span style={{ width: `${(g.share / maxShare) * 100}%` }} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
          <p className="todohint">
            Grundlast: Leerlauf des Prozessors (gelernt: {watt(d.settings.idlePkgW)}), übrige Hardware und Netzteil – fällt auch ohne
            Dienste an. Den Mehrverbrauch darüber teilt das Dashboard nach CPU-Zeit auf die Dienste auf (Schätzung; Festplatten- und
            Netzwerklast einzelner Dienste ist nicht messbar).
          </p>
        </>
      )}
    </article>
  )
}

// --- Monate ------------------------------------------------------------------------------------
function MonthsCard({ d }: { d: StromData }) {
  return (
    <article className="card bento__wide">
      <div className="card__head">
        <h3 className="card__title">Monate</h3>
        <span className="sec__note">bei {nf2.format(d.settings.priceCt / 100)} €/kWh</span>
      </div>
      {d.months.length === 0 ? (
        <div className="state">Noch keine Monatswerte.</div>
      ) : (
        <div className="sp-table-wrap">
          <table className="sp-table st-table">
            <thead>
              <tr>
                <th>Monat</th>
                <th className="r">Verbrauch</th>
                <th className="r">Kosten</th>
                <th className="r">Ø Leistung</th>
                <th className="r">Hochrechnung</th>
              </tr>
            </thead>
            <tbody>
              {d.months.map((m) => (
                <tr key={m.month}>
                  <td>{monthName(m.month)}</td>
                  <td className="r num">{kwh(m.kwh)}</td>
                  <td className="r num">{eur(m.eur)}</td>
                  <td className="r num">{m.avgW != null ? watt(m.avgW) : '–'}</td>
                  <td className="r num">
                    {m.coverage < 0.97 && m.projectedEur != null ? (
                      <>
                        {eur(m.projectedEur)} <span className="row__meta">({nf0.format(m.coverage * 100)} % gemessen)</span>
                      </>
                    ) : (
                      '–'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </article>
  )
}

// --- Akku ----------------------------------------------------------------------------------------
const BAT_STATUS: Record<string, string> = {
  Full: 'voll',
  Charging: 'lädt',
  Discharging: 'entlädt',
  'Not charging': 'lädt nicht',
  Unknown: 'unbekannt'
}
function BatteryCard({ b }: { b: NonNullable<StromData['battery']> }) {
  const health = b.healthPct
  return (
    <article className="card">
      <div className="card__head">
        <h3 className="card__title">Akku</h3>
        <span className="sec__note">{b.status ? (BAT_STATUS[b.status] ?? b.status) : ''}{b.capacityPct != null ? ` · ${b.capacityPct} %` : ''}</span>
      </div>
      <dl className="sp-facts">
        <div>
          <dt>Gesundheit</dt>
          <dd className={`num ${health != null && health < 70 ? 'down' : ''}`}>{health != null ? `${nf0.format(health)} %` : '–'}</dd>
        </div>
        <div>
          <dt>Ladezyklen</dt>
          <dd className="num">{b.cycles ?? '–'}</dd>
        </div>
        <div>
          <dt>Kapazität</dt>
          <dd className="num">{b.energyFullWh != null ? `${nf1.format(b.energyFullWh)} Wh` : '–'}</dd>
        </div>
        <div>
          <dt>Neu</dt>
          <dd className="num">{b.energyDesignWh != null ? `${nf1.format(b.energyDesignWh)} Wh` : '–'}</dd>
        </div>
      </dl>
      {b.conservationMode === false && b.onAc && (
        <p className="todohint">
          Der Laptop hängt dauerhaft am Netzteil und hält den Akku bei 100 % – das altert ihn am schnellsten. Lenovos
          Akkuschonmodus begrenzt auf ca. 60 %:
          <code className="st-code">echo 1 | sudo tee /sys/bus/platform/drivers/ideapad_acpi/VPC2004:00/conservation_mode</code>
          (gilt bis zum nächsten Neustart).
        </p>
      )}
      {b.conservationMode === true && <p className="todohint">Akkuschonmodus ist an – der Akku wird nur bis ca. 60 % geladen.</p>}
    </article>
  )
}

// --- Einstellungen + Messmethode -----------------------------------------------------------------
function SettingsCard({ d, reload }: { d: StromData; reload: () => void }) {
  const s = d.settings
  const [price, setPrice] = useState(nf2.format(s.priceCt))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setMsg(null)
    setBusy(true)
    try {
      const res = await fetch('/api/strom/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priceCt: price.replace(/\./g, '').replace(',', '.') })
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Speichern fehlgeschlagen')
      setMsg('Gespeichert – alle Kosten sind neu berechnet.')
      reload()
    } catch (err) {
      setMsg((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card bento__full">
      <div className="card__head">
        <h3 className="card__title">Strompreis und Messmethode</h3>
        {s.priceIsDefault && <span className="sp-badge">Preis ist eine Annahme</span>}
      </div>
      <form className="sp-buy st-price" onSubmit={save}>
        <label className="sp-buy__label" htmlFor="st-price">Arbeitspreis</label>
        <input id="st-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} aria-describedby="st-price-hint" />
        <span className="st-price__unit">ct/kWh</span>
        <button className="btn btn--sm" type="submit" disabled={busy}>{busy ? 'Speichert …' : 'Speichern'}</button>
        {msg && <span className="row__meta" role="status">{msg}</span>}
      </form>
      <p id="st-price-hint" className="st-foot">
        Steht auf der Stromrechnung als „Arbeitspreis“ (brutto). Der Grundpreis fällt ohnehin an und zählt hier nicht mit.
      </p>
      <dl className="st-method">
        <div>
          <dt>Prozessor & Grafik</dt>
          <dd>gemessen über den Energiezähler im Chip (RAPL), alle 10 Sekunden</dd>
        </div>
        <div>
          <dt>RAM, SSD, WLAN, Board</dt>
          <dd>
            {s.restSource === 'kalibriert'
              ? `${watt(s.restW)}, per Akku-Messung geeicht am ${new Date(s.calibratedAt!).toLocaleDateString('de-DE')}`
              : `${watt(s.restW)} geschätzt – wird geeicht, sobald der Laptop ein paar Minuten am Akku läuft`}
          </dd>
        </div>
        <div>
          <dt>Netzteil</dt>
          <dd>{nf0.format(s.efficiency * 100)} % Wirkungsgrad angenommen (typisch bei geringer Last)</dd>
        </div>
        <div>
          <dt>Leerlauf Prozessor</dt>
          <dd>
            {watt(s.idlePkgW)} {s.idleLearnedAt ? 'aus den Messwerten gelernt' : '(Startwert, wird nach 30 Minuten gelernt)'}
          </dd>
        </div>
      </dl>
      <p className="sl-disclaimer">
        Ein Zwischenstecker-Messgerät an der Steckdose wäre noch genauer – die Werte hier liegen erfahrungsgemäß im Bereich
        von ±15 %. Gemessen wird seit{' '}
        {d.status.since ? new Date(d.status.since).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–'}.
      </p>
    </article>
  )
}

// --- Seite -------------------------------------------------------------------------------------------
export default function StromSection() {
  const { data, loading, error, reload } = useApi<StromData>('/api/strom', 2 * 60 * 1000)
  const liveApi = useApi<{ live: Live | null; status: Status }>('/api/strom/live', 10 * 1000)
  const live = liveApi.data?.live ?? data?.live ?? null

  if (!data) {
    return (
      <PageSection title="Strom" icon={BoltIcon}>
        <div className="card">
          <div className="state">{loading ? 'Lädt …' : error}</div>
        </div>
      </PageSection>
    )
  }

  return (
    <PageSection title="Strom" icon={BoltIcon} note="Stromverbrauch des Servers (IdeaPad) · live alle 10 s">
      <div className="bento sp st">
        <StatusBanner s={{ ...data.status, ...(liveApi.data?.status ?? {}) }} />
        <Hints hints={data.hints} />
        <Kpis d={data} live={live} />
        <HistoryCard d={data} />
        <LiveCard live={live} d={data} />
        <BreakdownCard d={data} />
        <MonthsCard d={data} />
        {data.battery && <BatteryCard b={data.battery} />}
        <SettingsCard d={data} reload={reload} />
      </div>
    </PageSection>
  )
}
