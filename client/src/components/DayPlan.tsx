import { useEffect, useRef, useState } from 'react'
import DayRuler from './DayRuler.tsx'
import type { RulerBlock, RulerKind } from './DayRuler.tsx'

// ===========================================================================
// Tagesplan: Typen und Bausteine für die Startseite (kompakt, default export)
// und den Tab „Tagesplan“ (modules/DayPlanSection.tsx). Alles kommt fertig
// gerechnet aus /api/dayplan (server/day-plan.js).
// ===========================================================================

export interface PlanBlock {
  kind: RulerKind
  title: string
  start: number
  end: number
  startTime: string
  endTime: string
  info?: string
  calendar?: string
  source?: string
}
export interface PlanNote {
  kind: 'sleep-in' | 'study-early' | 'early-end' | 'no-school' | 'gap' | 'shift'
  title: string
  detail: string
  basis?: string
}
export interface PlanWarning {
  date: string
  label: string
  inDays: number
  level: 'soon' | 'ahead'
  text: string
  with: string
  event: string
}
export interface PlanDay {
  date: string
  label: string
  weekday: string
  inDays: number
  week: string | null
  schoolDay: boolean
  breakName: string | null
  wake: { time: string; min: number; why: string }
  bedtime: { time: string; min: number; sleepTargetMs: number; expectedSleepMs: number; nextWake: string }
  school: { start: string; end: string; regularStart: string; regularEnd: string } | null
  blocks: PlanBlock[]
  chips: { kind: string; title: string }[]
  notes: PlanNote[]
  warnings: PlanWarning[]
}
export interface AiAdvice {
  mode: 'evening' | 'morning'
  forDate: string
  headline: string
  decision: string
  wake: string | null
  bedtime: string | null
  reasoning: string
  actions: string[]
  confidence: 'hoch' | 'mittel' | 'niedrig'
  corrected?: string
  createdAt: string
}
export interface DayPlanData {
  today: string
  days: PlanDay[]
  warnings: PlanWarning[]
  ignoredFamilyEvents: number
  ai?: { configured: boolean; morning: AiAdvice | null; evening: AiAdvice | null; request: { mode: string; at: string } | null }
}

export const hm = (ms: number) => {
  const min = Math.round(ms / 60000)
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}`
}
export const dur = (min: number) => {
  const m = Math.round(min)
  if (m < 60) return `${m} min`
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`
}
export const shortDay = (d: PlanDay) =>
  d.inDays === 0 ? 'Heute' : d.inDays === 1 ? 'Morgen' : `${d.weekday.slice(0, 2)} ${Number(d.date.slice(8))}.`

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })

/** Minuten seit Mitternacht; bis 03:00 zählt noch zum Vortag. */
export const nowMinutes = () => {
  const d = new Date()
  const m = d.getHours() * 60 + d.getMinutes()
  return m < 180 ? m + 1440 : m
}

/** Lernblöcke tragen alle Themen im Titel („Kunst: A · B · C“) – kurz: „Lernen Kunst“. */
export function blockName(b: PlanBlock) {
  if (b.kind === 'study') {
    const subject = b.title.split(':')[0].trim()
    return subject.length < 30 ? `Lernen ${subject}` : 'Lernen'
  }
  return b.title.length > 42 ? `${b.title.slice(0, 40)}…` : b.title
}
/** Themen eines Lernblocks als Liste (leer bei anderen Blöcken). */
export function blockTopics(b: PlanBlock) {
  if (b.kind !== 'study' || !b.title.includes(':')) return []
  return b.title
    .slice(b.title.indexOf(':') + 1)
    .split(' · ')
    .map((t) => t.trim())
    .filter(Boolean)
}

export function rulerBlocks(day: PlanDay): RulerBlock[] {
  const clashing = new Set(day.warnings.map((w) => w.event))
  return day.blocks.map((b) => ({
    start: b.start,
    end: b.end,
    name: blockName(b),
    kind: b.kind,
    info: b.kind === 'study' ? `${b.startTime}–${b.endTime}` : b.info ?? `${b.startTime}–${b.endTime}`,
    clash: clashing.has(b.title) && (b.kind === 'event' || b.kind === 'gym' || b.kind === 'work')
  }))
}

/** Was im Tag wirklich zählt – ohne Pausen, Wege, Schlaf und freie Lücken. */
const KEY: RulerKind[] = ['school', 'cancelled', 'event', 'gym', 'study', 'work']
export const isKeyBlock = (b: PlanBlock) => KEY.includes(b.kind)

/** Claudes Einschätzung für den Tag (Morgen- bzw. Abendrunde), falls vorhanden. */
export function adviceFor(day: PlanDay, ai: DayPlanData['ai']) {
  if (!ai) return null
  if (day.inDays === 0) return (ai.morning?.forDate === day.date ? ai.morning : null) ?? (ai.evening?.forDate === day.date ? ai.evening : null)
  if (day.inDays === 1 && ai.evening?.forDate === day.date) return ai.evening
  return null
}

/** Claudes Einschätzung für den gewählten Tag – mit Knopf zum Neu-Fragen. */
export function AiCoach({ day, ai, onReload }: { day: PlanDay; ai: NonNullable<DayPlanData['ai']>; onReload: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Heute: Morgenrunde vor Abendrunde; morgen: die Abendrunde von heute.
  const advice = adviceFor(day, ai)
  // Angefragt: Der Runner auf dem Server holt die Anfrage innerhalb von
  // 2 Minuten ab – solange alle 20 s nachsehen.
  const pending = Boolean(ai.request)
  useEffect(() => {
    if (!pending) return
    const t = setInterval(onReload, 20_000)
    return () => clearInterval(t)
  }, [pending, onReload])
  if (day.inDays > 1) return null
  if (!ai.configured) {
    return <p className="dp-ai-off">Claude-Coach ist aus – der Runner auf dem Server (scripts/ai-coach-runner.sh) meldet sich nicht.</p>
  }
  const ask = async () => {
    setBusy(true)
    setErr(null)
    try {
      const res = await fetch(`/api/dayplan/ai?mode=${day.inDays === 0 ? 'morning' : 'evening'}`, { method: 'POST' })
      if (!res.ok) setErr('Anfrage ging nicht durch.')
      onReload()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="dp-ai" aria-live="polite">
      <div className="dp-ai__top">
        <span className="dp-ai__lab">Claude</span>
        {advice && (
          <span className="dp-ai__meta">
            {advice.mode === 'evening' ? 'Abendrunde' : 'Morgenrunde'} · {timeOf(advice.createdAt)} · Sicherheit {advice.confidence}
          </span>
        )}
        <button className="dr-now" onClick={ask} disabled={busy || pending}>
          {pending ? 'Claude denkt nach …' : advice ? 'Neu fragen' : 'Claude fragen'}
        </button>
      </div>
      {advice ? (
        <>
          <p className="dp-ai__head">{advice.headline}</p>
          {(advice.wake || advice.bedtime) && (
            <p className="dp-ai__times">
              {advice.wake && (
                <span>
                  <b>{advice.wake}</b> Wecker{advice.wake !== day.wake.time ? ` (Plan: ${day.wake.time})` : ''}
                </span>
              )}
              {advice.bedtime && (
                <span>
                  <b>{advice.bedtime}</b> ins Bett
                </span>
              )}
            </p>
          )}
          <p className="dp-ai__why">{advice.reasoning}</p>
          {advice.actions.length > 0 && (
            <ul className="dp-ai__acts">
              {advice.actions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          )}
          {advice.corrected && <p className="dp-ai__why">{advice.corrected}</p>}
        </>
      ) : (
        <p className="dp-ai__why">
          {day.inDays === 0 ? 'Die Morgenrunde kommt, sobald WHOOP deine Nacht gewertet hat.' : 'Die Abendrunde kommt um 20:30 – oder jetzt per Knopf.'}
        </p>
      )}
      {pending && <p className="dp-ai__why">Angefragt – die Antwort kommt in ein, zwei Minuten.</p>}
      {err && <p className="dp-ai__why is-err">{err}</p>}
    </div>
  )
}

/** Tagesauswahl als Pillen – auf der Startseite die ersten Tage, im Tab alle. */
export function DayPills({ days, sel, onSelect }: { days: PlanDay[]; sel: number; onSelect: (i: number) => void }) {
  return (
    <div className="dp-days" role="tablist" aria-label="Tag wählen">
      {days.map((d, i) => (
        <button
          key={d.date}
          role="tab"
          aria-selected={i === sel}
          className={`dp-day ${i === sel ? 'is-on' : ''} ${d.schoolDay ? '' : 'is-off'}`}
          onClick={() => onSelect(i)}
        >
          {shortDay(d)}
          {d.warnings.length > 0 && <i className={`dp-dot is-${d.warnings[0].level}`} aria-label="Warnung" />}
        </button>
      ))}
    </div>
  )
}

/** Die drei Eckdaten: aufstehen, Schule, ins Bett. */
export function DayFacts({ day }: { day: PlanDay }) {
  return (
    <>
      <span className="dp-fact">
        <b>{day.wake.time}</b> aufstehen
      </span>
      <span className="dp-fact">
        {day.school ? (
          <>
            <b>
              {day.school.start}–{day.school.end}
            </b>{' '}
            Schule{day.week ? ` · ${day.week}-Woche` : ''}
          </>
        ) : (
          <>
            <b>Frei</b> {day.breakName ?? (day.weekday === 'Samstag' || day.weekday === 'Sonntag' ? 'Wochenende' : '')}
          </>
        )}
      </span>
      <span className="dp-fact">
        <b>{day.bedtime.time}</b> ins Bett
      </span>
    </>
  )
}

// ===========================================================================
// Startseite: kompakte Fassung. Eckdaten, Tagesregler, „Jetzt / Als Nächstes“
// und nur die Warnungen. Hinweise, Claude-Coach, Ablauf und Wochenblick
// stehen ausführlich im Tab „Tagesplan“ (modules/DayPlanSection.tsx).
// ===========================================================================
export default function DayPlan({
  data,
  loading,
  onOpenFull
}: {
  data: DayPlanData | null
  loading: boolean
  onOpenFull?: () => void
}) {
  const [sel, setSel] = useState(0)
  const home = useRef<(() => void) | null>(null)
  const [now, setNow] = useState(nowMinutes)
  useEffect(() => {
    const t = setInterval(() => setNow(nowMinutes()), 60_000)
    return () => clearInterval(t)
  }, [])
  const days = (data?.days ?? []).slice(0, 3)
  const day = days[Math.min(sel, days.length - 1)]

  if (!day) {
    return (
      <section className="dp" aria-label="Tagesplan">
        <h2 className="dr-title">Dein Tag</h2>
        <div className="sx-meta">{loading ? 'Lädt …' : 'Tagesplan gerade nicht verfügbar.'}</div>
      </section>
    )
  }

  const title = day.inDays === 0 ? 'Dein Tag' : day.inDays === 1 ? 'Dein Morgen' : `Dein ${day.weekday}`
  const isToday = day.inDays === 0
  const key = day.blocks.filter(isKeyBlock)
  const current = isToday
    ? [...day.blocks].filter((b) => b.start <= now && now < b.end).sort((a, b) => KEY.indexOf(b.kind) - KEY.indexOf(a.kind))[0]
    : undefined
  const next = (isToday ? key.filter((b) => b.start > now) : key).slice(0, isToday ? 3 : 4)
  const advice = adviceFor(day, data?.ai)
  const otherWarnings = (data?.warnings ?? []).filter((w) => w.date !== day.date).length
  const extra = [
    day.notes.length ? `${day.notes.length} Hinweis${day.notes.length === 1 ? '' : 'e'}` : '',
    otherWarnings ? `${otherWarnings} Warnung${otherWarnings === 1 ? '' : 'en'} an anderen Tagen` : ''
  ].filter(Boolean)

  return (
    <section className="dp dp--compact" aria-label="Tagesplan">
      <div className="dp-head">
        <h2 className="dr-title">{title}</h2>
        <DayPills days={days} sel={sel} onSelect={setSel} />
      </div>

      <div className="dp-facts">
        <DayFacts day={day} />
        {day.chips.map((c) => (
          <span key={c.title} className={`sx-tag ${c.kind === 'exam' ? 'is-down' : ''}`}>
            {c.title}
          </span>
        ))}
        <button className="dr-now" onClick={() => home.current?.()}>
          {isToday ? 'Jetzt' : 'Aufstehen'}
        </button>
      </div>

      <DayRuler blocks={rulerBlocks(day)} bedtime={day.bedtime.min} isToday={isToday} startAt={day.wake.min} homeRef={home} />

      {(current || next.length > 0) && (
        <div className="dp-next">
          {current && (
            <div className={`dp-step is-now is-${current.kind}`}>
              <span className="dp-step__l">Jetzt · noch {dur(current.end - now)}</span>
              <span className="dp-step__t">{blockName(current)}</span>
            </div>
          )}
          {next.map((b) => (
            <div key={`${b.start}-${b.title}`} className={`dp-step is-${b.kind}`}>
              <span className="dp-step__l num">
                {b.startTime}–{b.endTime}
              </span>
              <span className="dp-step__t">{blockName(b)}</span>
            </div>
          ))}
        </div>
      )}

      {(day.warnings.length > 0 || advice) && (
        <ul className="dp-list">
          {day.warnings.slice(0, 2).map((w) => (
            <li key={w.text} className="dp-item is-warn">
              <i />
              <span>{w.text}</span>
            </li>
          ))}
          {advice && (
            <li className="dp-item is-ai">
              <i />
              <span>
                <b>Claude:</b> {advice.headline}
              </span>
            </li>
          )}
        </ul>
      )}

      {onOpenFull && (
        <div className="dp-foot">
          <button className="hc-open" onClick={onOpenFull}>
            Ganzer Tagesplan →
          </button>
          {extra.length > 0 && <span className="sx-meta">{extra.join(' · ')}</span>}
        </div>
      )}
    </section>
  )
}
