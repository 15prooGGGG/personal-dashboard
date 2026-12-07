import { Fragment, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import DayPlan from '../components/DayPlan.tsx'
import StudyPlan from '../components/StudyPlan.tsx'
import type { StudyPlanData } from '../components/StudyPlan.tsx'
import type { DayPlanData } from '../components/DayPlan.tsx'
import { useApi } from '../lib/useApi.ts'
import { useHistory } from '../lib/useStocks.ts'
import { formatCurrency, formatPercent } from '../lib/format.ts'
import { countdownLabel, daysUntil, greeting, relativeTime } from '../lib/time.ts'
import type { Quote, CalendarEvent, MailItem, SubstitutionPlan } from '../types.ts'
import { DEFAULT_SYMBOL } from './MarketsSection.tsx'

// ===========================================================================
// Startseite: ruhiger Kopf mit einem Satz über den Tag, darunter eine
// Kennzahlenleiste, der Tag als Zeitleiste (DayPlan.tsx) mit Körper, Schule
// und Depot daneben, dann Termine/Postfach/Projekte und der Lernplan.
// ===========================================================================

interface WhoopData {
  configured: boolean
  connected: boolean
  recovery?: { score: number; hrv: number; restingHr: number } | null
  strain?: number | null
  sleep?: { performance: number; durationMs: number | null } | null
}
interface SleepNight {
  bedtime: string
  wake: string
  durationMs: number
  awakeMs: number
  lightMs: number
  deepMs: number
  remMs: number
  disturbances: number
  performance: number | null
  efficiency: number | null
  need: { baselineMs: number; debtMs: number; strainMs: number; napMs: number } | null
}
interface SleepData {
  connected: boolean
  days?: { sleep: SleepNight | null }[]
  coaching?: {
    recommendations: { id: string; kind: string; title: string; detail: string; basis: string }[]
    plan: { bedtime: string; wake: string; sleepTargetMs: number } | null
  }
}
interface Lesson {
  type: 'lesson' | 'break' | 'free'
  start: string | null
  end: string | null
  subject?: string | null
  room?: string | null
  period: number
}
interface PlanData {
  configured: boolean
  week: 'A' | 'B' | null
  day: string | null
  today: Lesson[]
  upcoming: { date: string; day: string; week: string; inDays: number; lessons: Lesson[] } | null
}
interface VaultData {
  configured: boolean
  counts?: { notes: number; projects: number; openTasks: number }
  projects?: { title: string; path: string; openTasks: number; doneTasks: number }[]
}

const hm = (ms: number) => {
  const min = Math.round(ms / 60000)
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}`
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
const weekday = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '')

/** Aufeinanderfolgende Stunden im selben Fach zu einem Block zusammenfassen. */
function mergeLessons(lessons: Lesson[]) {
  const out: { subject: string; room: string; start: string; end: string; from: number; to: number }[] = []
  for (const l of lessons) {
    if (l.type !== 'lesson' || !l.start || !l.end) continue
    const prev = out[out.length - 1]
    // Gleiches Fach in direkt folgender Stunde = Doppelstunde (Pausen dazwischen egal).
    if (prev && prev.subject === l.subject && prev.to + 1 === l.period) {
      prev.end = l.end
      prev.to = l.period
    } else {
      out.push({ subject: l.subject ?? 'Unterricht', room: l.room ?? '', start: l.start, end: l.end, from: l.period, to: l.period })
    }
  }
  return out
}

const isExam = (e: CalendarEvent) => /klausur|klassenarbeit|prüfung/i.test(e.title)
/** „Klausur: Mathematik (LK + GK)“ → „Mathe“ */
function examName(title: string) {
  const s = title.replace(/^(klausur|klassenarbeit|prüfung)\s*:\s*/i, '').replace(/\s*\(.*\)\s*$/, '').trim()
  return shortSubject(s)
}
/** Lange Fachnamen kürzen, damit die Klausurliste auch auf dem Handy in eine Zeile passt. */
function shortSubject(s: string) {
  return s
    .replace(/^Mathematik/, 'Mathe')
    .replace(/^Politikwissenschaft(en)?/, 'Politik')
    .replace(/^Sozialwissenschaft(en)?/, 'SoWi')
    .replace(/^Religionslehre/, 'Religion')
}

// Kleine Bausteine für die Karten
// Kleine Bausteine für die Karten
function Card({
  id,
  title,
  note,
  onOpen,
  openLabel,
  children,
  className = ''
}: {
  id?: string
  title: string
  note?: ReactNode
  onOpen?: () => void
  openLabel?: string
  children: ReactNode
  className?: string
}) {
  return (
    <section id={id} className={`hc ${className}`} aria-label={title}>
      <div className="hc-head">
        <h2 className="hc-title">{title}</h2>
        {note && <span className="hc-note">{note}</span>}
      </div>
      {children}
      {onOpen && (
        <button className="hc-open" onClick={onOpen}>
          {openLabel ?? 'Öffnen'} →
        </button>
      )}
    </section>
  )
}
const Loading = () => <div className="sx-meta">Lädt …</div>

export default function OverviewSection({ quotes, onOpen }: { quotes: Quote[]; onOpen: (id: string) => void }) {
  const whoop = useApi<WhoopData>('/api/whoop', 10 * 60 * 1000)
  const sleep = useApi<SleepData>('/api/sleep', 15 * 60 * 1000)
  const plan = useApi<PlanData>('/api/stundenplan', 10 * 60 * 1000)
  const dayPlan = useApi<DayPlanData>('/api/dayplan', 5 * 60 * 1000)
  const studyPlan = useApi<StudyPlanData>('/api/studyplan', 10 * 60 * 1000)
  const subs = useApi<SubstitutionPlan>('/api/substitutions', 10 * 60 * 1000)
  const cal = useApi<{ configured: boolean; events: CalendarEvent[] }>('/api/calendar', 10 * 60 * 1000)
  const mail = useApi<{ configured: boolean; mails: MailItem[] }>('/api/mail', 5 * 60 * 1000)
  const vault = useApi<VaultData>('/api/vault', 10 * 60 * 1000)
  const examPlan = useApi<{ configured: boolean; exams: { date: string; subject: string; kind: string; note: string | null }[] }>('/api/exams', 30 * 60 * 1000)
  const { history } = useHistory(DEFAULT_SYMBOL, '1mo', '1d')

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])

  // ---- abgeleitete Werte -------------------------------------------------
  const rec = whoop.data?.recovery ?? null
  const night = sleep.data?.days?.[0]?.sleep ?? null
  const coachPlan = sleep.data?.coaching?.plan ?? null
  const training = sleep.data?.coaching?.recommendations.find((r) => r.kind === 'training') ?? null
  const up = plan.data?.upcoming ?? null
  const upBlocks = up ? mergeLessons(up.lessons) : []
  const nowHm = now.toTimeString().slice(0, 5)
  const nextBlock = up && up.inDays === 0 ? upBlocks.find((b) => b.start > nowHm) ?? upBlocks[0] : upBlocks[0]
  const upLabel = !up ? '' : up.inDays === 0 ? 'heute' : up.inDays === 1 ? 'morgen' : `am ${up.day}`
  const events = cal.data?.events ?? []
  // Klausuren: aus dem Klausurplan im Second Brain (alle Termine); falls der
  // fehlt, aus dem Kalender (der reicht nur 14 Tage weit).
  const exams = examPlan.data?.configured
    ? examPlan.data.exams.map((e) => ({
        id: `${e.date}-${e.subject}`,
        title: shortSubject(e.subject),
        kind: e.kind,
        start: `${e.date}T00:00:00`
      }))
    : events.filter(isExam).filter((e) => daysUntil(e.start) >= 0).map((e) => ({ id: e.id, title: examName(e.title), kind: '', start: e.start }))
  const examDate = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace(',', '')
  const agenda = events.filter((e) => !isExam(e)).slice(0, 4)
  const hero = quotes.find((q) => q.symbol === DEFAULT_SYMBOL) ?? quotes[0]

  // Projekte: Notizen in einem Projektordner zu einem Projekt zusammenfassen.
  const projects = useMemo(() => {
    const groups = new Map<string, { name: string; open: number }>()
    for (const p of vault.data?.projects ?? []) {
      const seg = p.path.split('/')[1] ?? p.title
      const name = seg.replace(/\.md$/, '')
      const g = groups.get(name) ?? { name, open: 0 }
      g.open += p.openTasks
      groups.set(name, g)
    }
    return [...groups.values()].filter((g) => g.open > 0).sort((a, b) => b.open - a.open)
  }, [vault.data])

  // ---- Chart für die Depot-Karte -----------------------------------------
  const chart = useMemo(() => {
    const pts = history?.points.map((p) => p.close).filter((v): v is number => v != null) ?? []
    if (pts.length < 2) return null
    const W = 300, H = 80
    const min = Math.min(...pts), max = Math.max(...pts), span = max - min || 1
    const x = (i: number) => (i / (pts.length - 1)) * (W - 4) + 2
    const y = (v: number) => 6 + (1 - (v - min) / span) * (H - 12)
    let d = `M${x(0)} ${y(pts[0])}`
    for (let i = 1; i < pts.length; i++) {
      const mx = (x(i - 1) + x(i)) / 2
      d += ` C${mx} ${y(pts[i - 1])} ${mx} ${y(pts[i])} ${x(i)} ${y(pts[i])}`
    }
    const month = ((pts[pts.length - 1] - pts[0]) / pts[0]) * 100
    return { d, area: `${d} L${x(pts.length - 1)} ${H} L${x(0)} ${H} Z`, month }
  }, [history])

  const needMs = night?.need ? night.need.baselineMs + night.need.debtMs + night.need.strainMs - night.need.napMs : null
  const recColor = !rec ? 'var(--line-strong)' : rec.score >= 67 ? 'var(--good)' : rec.score >= 34 ? 'var(--amber)' : 'var(--down)'
  const recWord = !rec ? '' : rec.score >= 67 ? 'Gut erholt' : rec.score >= 34 ? 'Mittel erholt' : 'Wenig erholt'

  // ---- Kopf: ein Satz über den Tag ---------------------------------------
  const words = `${greeting(now)}, Lauri.`.split(' ')
  const examSoon = exams[0]
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  const Tok = ({ to, children, dot }: { to: string; children: ReactNode; dot?: string }) => (
    <button className="ov-tok" onClick={() => jump(to)}>
      {dot && <i style={{ background: dot }} />}
      {children}
    </button>
  )
  const clauses: ReactNode[] = []
  if (rec)
    clauses.push(
      <>
        Du bist zu{' '}
        <Tok to="hc-body" dot={recColor}>
          {Math.round(rec.score)} % erholt
        </Tok>
      </>
    )
  if (up && nextBlock)
    clauses.push(
      <>
        {up.inDays === 0 ? 'als Nächstes kommt' : `${upLabel} beginnt um`}{' '}
        <Tok to="hc-day">
          {nextBlock.start} {nextBlock.subject}
        </Tok>
      </>
    )
  if (examSoon)
    clauses.push(
      <>
        {examSoon.title} ist in <Tok to="hc-school">{countdownLabel(examSoon.start).replace('in ', '')}</Tok>
      </>
    )

  // ---- Kennzahlenleiste ----------------------------------------------------
  const kpis: { label: string; value: ReactNode; note: ReactNode; tone?: string; to: string }[] = [
    {
      label: 'Recovery',
      value: rec ? `${Math.round(rec.score)} %` : '–',
      note: rec ? `HRV ${Math.round(rec.hrv)} ms · Puls ${Math.round(rec.restingHr)}` : whoop.loading ? 'lädt …' : 'keine Daten',
      tone: rec ? recColor : undefined,
      to: 'hc-body'
    },
    {
      label: 'Schlaf',
      value: night ? hm(night.durationMs) : '–',
      note: night ? (needMs ? `Bedarf ${hm(needMs)}` : `${clock(night.bedtime)}–${clock(night.wake)}`) : sleep.loading ? 'lädt …' : 'keine Daten',
      to: 'hc-body'
    },
    {
      label: 'Nächste Klausur',
      value: examSoon ? `${daysUntil(examSoon.start)} ${daysUntil(examSoon.start) === 1 ? 'Tag' : 'Tage'}` : '–',
      note: examSoon ? `${examSoon.title} · ${examDate(examSoon.start)}` : 'nichts geplant',
      to: 'hc-school'
    },
    {
      label: hero?.short ?? hero?.name ?? 'Depot',
      value: hero?.price != null ? formatCurrency(hero.price, hero.currency) : '–',
      note: hero?.changePercent != null ? `${formatPercent(hero.changePercent)} heute` : 'Kurs lädt …',
      tone: hero?.changePercent != null ? (hero.changePercent < 0 ? 'var(--down)' : 'var(--up)') : undefined,
      to: 'hc-money'
    }
  ]

  return (
    <div className="ov">
      <header className="ov-head">
        <div className="ov-meta">
          <span className="ov-live">
            <i />
            Live
          </span>
          <span>
            {now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}
            {plan.data?.week ? ` · ${plan.data.week}-Woche` : ''}
          </span>
          <span className="num">{now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</span>
        </div>
        <h1 className="ov-title">
          {/* Leerzeichen außerhalb der inline-block-Spans, sonst verschluckt. */}
          {words.map((w, i) => (
            <Fragment key={i}>
              {i > 0 && ' '}
              <span className="ov-w" style={{ ['--w' as string]: i }}>
                {w}
              </span>
            </Fragment>
          ))}
        </h1>
        {clauses.length > 0 && (
          <p className="ov-line">
            {clauses.map((c, i) => (
              <Fragment key={i}>
                {i > 0 && (i === clauses.length - 1 ? ' und ' : ', ')}
                <span className="ov-w" style={{ ['--w' as string]: i + 3 }}>
                  {c}
                </span>
              </Fragment>
            ))}
            .
          </p>
        )}
      </header>

      <section className="ov-kpis" aria-label="Kennzahlen">
        {kpis.map((k) => (
          <button key={k.label} className="ov-kpi" onClick={() => jump(k.to)}>
            <span className="ov-kpi__l">{k.label}</span>
            <span className="ov-kpi__v num">{k.value}</span>
            <span className="ov-kpi__n" style={k.tone ? { color: k.tone } : undefined}>
              {k.note}
            </span>
          </button>
        ))}
      </section>

      <div className="ov-main">
        <div id="hc-day" className="hc hc--day">
          <DayPlan data={dayPlan.data} loading={dayPlan.loading} onReload={dayPlan.reload} />
        </div>

        <div className="ov-side">
          <Card id="hc-body" title={rec ? recWord : 'Körper'} note={night ? `${clock(night.bedtime)}–${clock(night.wake)}` : undefined} onOpen={() => onOpen('sleep')} openLabel="Schlaf">
            {!rec ? (
              whoop.loading ? <Loading /> : <div className="sx-meta">Keine Recovery-Daten.</div>
            ) : (
              <div className="hc-body">
                <svg className="hc-ring" viewBox="0 0 88 88" aria-hidden>
                  <circle cx="44" cy="44" r="38" className="hc-ring__track" />
                  <circle cx="44" cy="44" r="38" className="hc-ring__val" style={{ stroke: recColor, ['--f' as string]: rec.score / 100 }} />
                  <text x="44" y="51" textAnchor="middle" className="hc-ring__num">
                    {Math.round(rec.score)}
                  </text>
                </svg>
                <div className="hc-stack">
                  <span className="hc-strong">
                    {night ? `${hm(night.durationMs)} Schlaf` : 'Schlaf fehlt'}
                    {night?.performance != null ? ` · ${Math.round(night.performance)} %` : ''}
                  </span>
                  {training && <span className="sx-meta">{training.title}</span>}
                  {coachPlan && <span className="sx-meta">Heute spätestens {coachPlan.bedtime} ins Bett</span>}
                </div>
              </div>
            )}
          </Card>

          <Card
            id="hc-school"
            title="Schule"
            note={subs.data?.fetchedAt ? `Vertretung ${relativeTime(subs.data.fetchedAt)}` : undefined}
            onOpen={() => onOpen('substitutions')}
            openLabel="Vertretungsplan"
          >
            <div className="hc-rows">
              <div className="hc-row">
                <i style={{ background: subs.data?.total ? 'var(--warm)' : 'var(--good)' }} />
                <span>
                  <b>
                    {!subs.data
                      ? subs.loading
                        ? 'Vertretung lädt …'
                        : 'Vertretungsplan nicht erreichbar'
                      : subs.data.total
                        ? `${subs.data.total} Änderung${subs.data.total === 1 ? '' : 'en'}`
                        : 'Keine Änderungen'}
                  </b>
                  {subs.data?.who && <span className="sx-meta"> · {subs.data.who}</span>}
                </span>
              </div>
              {up && nextBlock && (
                <div className="hc-row">
                  <i style={{ background: 'var(--accent)' }} />
                  <span>
                    <b>
                      {upLabel === 'heute' ? 'Als Nächstes' : `Erste Stunde ${upLabel}`}: {nextBlock.subject}
                    </b>
                    <span className="sx-meta">
                      {' '}
                      · {nextBlock.start}
                      {nextBlock.room ? ` · ${nextBlock.room}` : ''}
                    </span>
                  </span>
                </div>
              )}
            </div>
            {exams.length > 0 ? (
              <div className="hc-exams">
                {exams.slice(0, 4).map((e) => {
                  const d = daysUntil(e.start)
                  return (
                    <div className="hc-exam" key={e.id}>
                      <span className="hc-exam__t">
                        {e.title}
                        {e.kind ? <span className="sx-meta"> {e.kind}</span> : null}
                      </span>
                      <span className="sx-meta num">{examDate(e.start)}</span>
                      <span className={`sx-tag ${d <= 14 ? 'is-hot' : ''}`}>{d} T</span>
                    </div>
                  )
                })}
              </div>
            ) : examPlan.loading || cal.loading ? (
              <Loading />
            ) : (
              <div className="sx-meta">Keine Klausuren geplant.</div>
            )}
          </Card>

          <Card
            id="hc-money"
            title={hero?.name ?? 'Depot'}
            note={
              chart ? (
                <span style={{ color: chart.month < 0 ? 'var(--down)' : 'var(--up)' }}>1 Monat {formatPercent(chart.month)}</span>
              ) : undefined
            }
            onOpen={() => onOpen('stocks')}
            openLabel="Aktien"
          >
            {chart ? (
              <svg className="hc-chart" viewBox="0 0 300 80" preserveAspectRatio="none" aria-label="Kursverlauf über einen Monat">
                <path d={chart.area} className="hc-chart__area" />
                <path d={chart.d} className="hc-chart__line" vectorEffect="non-scaling-stroke" />
              </svg>
            ) : (
              <div className="sx-meta">Verlauf lädt …</div>
            )}
            <div className="hc-quotes">
              {quotes.slice(0, 4).map((q) => (
                <div className="hc-quote" key={q.symbol}>
                  <span>{q.short ?? q.name}</span>
                  <b className={`num ${q.changePercent != null && q.changePercent < 0 ? 'down' : 'up'}`}>
                    {q.changePercent != null ? formatPercent(q.changePercent) : '–'}
                  </b>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>

      <div className="ov-trio">
        <Card title="Termine" note="nächste Tage" onOpen={() => onOpen('calendar')} openLabel="Kalender">
          {agenda.length === 0 ? (
            cal.loading ? <Loading /> : <div className="sx-meta">Keine Termine.</div>
          ) : (
            <div className="hc-list">
              {agenda.map((e) => (
                <div className="hc-li" key={`${e.id}-${e.start}`}>
                  <span className="hc-li__main">
                    <b>{e.title}</b>
                    <span className="sx-meta">
                      {weekday(e.start)} · {e.allDay ? 'ganztägig' : clock(e.start)}
                    </span>
                  </span>
                  <span className={`sx-tag ${daysUntil(e.start) <= 1 ? 'is-hot' : ''}`}>{countdownLabel(e.start)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Wichtig"
          note={mail.data?.mails?.length ? `${mail.data.mails.length} Mail${mail.data.mails.length === 1 ? '' : 's'}` : undefined}
          onOpen={() => onOpen('mail')}
          openLabel="Postfach"
        >
          {(mail.data?.mails ?? []).length === 0 ? (
            mail.loading ? <Loading /> : <div className="sx-meta">Nichts Wichtiges.</div>
          ) : (
            <div className="hc-list">
              {mail.data!.mails.slice(0, 3).map((m) => (
                <div className="hc-li" key={m.id}>
                  <span className="hc-li__main">
                    <b>{m.subject}</b>
                    <span className="sx-meta">
                      {m.sender} · {relativeTime(m.receivedAt)}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Projekte"
          note={vault.data?.counts ? `${vault.data.counts.openTasks} offen` : undefined}
          onOpen={() => onOpen('vault')}
          openLabel="Second Brain"
        >
          {projects.length === 0 ? (
            vault.loading ? <Loading /> : <div className="sx-meta">Keine offenen Punkte.</div>
          ) : (
            <div className="hc-bars">
              {projects.slice(0, 4).map((p) => (
                <div className="hc-bar" key={p.name}>
                  <span>{p.name}</span>
                  <b className="num">{p.open}</b>
                  <i style={{ ['--v' as string]: `${(p.open / (projects[0].open || 1)) * 100}%` }} />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="hc hc--study">
        <StudyPlan
          data={studyPlan.data}
          loading={studyPlan.loading}
          dayPlan={dayPlan.data}
          onChange={() => {
            studyPlan.reload()
            dayPlan.reload()
          }}
        />
      </div>
    </div>
  )
}
