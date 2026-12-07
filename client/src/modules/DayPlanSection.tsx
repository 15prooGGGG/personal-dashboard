import { useEffect, useRef, useState } from 'react'
import PageSection from '../components/PageSection.tsx'
import DayRuler from '../components/DayRuler.tsx'
import { ClockIcon } from '../components/icons.tsx'
import {
  AiCoach,
  DayPills,
  blockName,
  blockTopics,
  dur,
  hm,
  nowMinutes,
  rulerBlocks
} from '../components/DayPlan.tsx'
import type { DayPlanData, PlanBlock, PlanDay } from '../components/DayPlan.tsx'
import { useApi } from '../lib/useApi.ts'

// ===========================================================================
// Tab „Tagesplan“: die ausführliche Fassung des Plans von der Startseite.
// Eckdaten mit Begründung, Tagesregler, Zeitbudget, der ganze Ablauf Block
// für Block (mit Lernthemen und Übungen), Claude-Coach, Hinweise, Warnungen
// und ein Wochenblick über alle geplanten Tage. Daten: /api/dayplan.
// ===========================================================================

const KIND_LABEL: Record<string, string> = {
  school: 'Schule',
  cancelled: 'Entfall',
  event: 'Termin',
  gym: 'Training',
  study: 'Lernen',
  work: 'Arbeit',
  morning: 'Morgen',
  commute: 'Weg',
  break: 'Pause',
  free: 'Frei',
  sleep: 'Schlaf'
}

const longDate = (d: PlanDay) =>
  new Date(`${d.date}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })

/** Minuten je Art zwischen Aufstehen und Schlafenszeit (Überlappungen zählen nicht doppelt). */
function budget(day: PlanDay) {
  const sum = (kinds: string[]) => {
    let total = 0
    let until = 0
    const bs = day.blocks.filter((b) => kinds.includes(b.kind)).sort((a, b) => a.start - b.start)
    for (const b of bs) {
      const s = Math.max(b.start, until, day.wake.min)
      const e = Math.min(b.end, day.bedtime.min)
      if (e > s) total += e - s
      until = Math.max(until, b.end)
    }
    return total
  }
  return [
    { kind: 'school', label: 'Schule', min: sum(['school']) },
    { kind: 'study', label: 'Lernen', min: sum(['study']) },
    { kind: 'gym', label: 'Training', min: sum(['gym']) },
    { kind: 'work', label: 'Arbeit', min: sum(['work']) },
    { kind: 'event', label: 'Termine', min: sum(['event']) },
    { kind: 'free', label: 'Frei', min: sum(['free']) }
  ].filter((x) => x.min > 0)
}

/** Ablauf ohne Schlafblöcke und ohne Mini-Lücken (< 15 min frei). */
function agenda(day: PlanDay) {
  return day.blocks
    .filter((b) => b.kind !== 'sleep' && !(b.kind === 'free' && b.end - b.start < 15))
    .sort((a, b) => a.start - b.start || a.end - b.end)
}

function AgendaRow({ b, state, now, parallel, clash }: { b: PlanBlock; state: 'past' | 'now' | 'next' | ''; now: number; parallel: boolean; clash: boolean }) {
  const topics = blockTopics(b)
  const detail = b.kind === 'study' ? null : b.info && !/^\d\d:\d\d–\d\d:\d\d$/.test(b.info) ? b.info : null
  const minor = b.kind === 'break' || b.kind === 'commute' || b.kind === 'free' || b.kind === 'morning'
  return (
    <li className={`dpx-row is-${b.kind} ${state ? `is-${state}` : ''} ${minor ? 'is-minor' : ''} ${parallel ? 'is-parallel' : ''}`}>
      <span className="dpx-row__time num">
        <b>{b.startTime}</b>
        <span>{b.endTime}</span>
      </span>
      <span className="dpx-row__bar" aria-hidden />
      <span className="dpx-row__body">
        <span className="dpx-row__top">
          <span className="dpx-row__title">{blockName(b)}</span>
          <span className="dpx-row__kind">{KIND_LABEL[b.kind] ?? b.kind}</span>
          <span className="dpx-row__dur">{dur(b.end - b.start)}</span>
          {state === 'now' && <span className="sx-tag is-hot">läuft · noch {dur(b.end - now)}</span>}
          {state === 'next' && <span className="sx-tag">als Nächstes</span>}
          {clash && <span className="sx-tag is-down">Konflikt</span>}
          {parallel && !clash && <span className="sx-tag">parallel</span>}
        </span>
        {detail && <span className="dpx-row__info">{detail}</span>}
        {b.calendar && <span className="dpx-row__info">Kalender: {b.calendar}</span>}
        {topics.length > 0 && (
          <ul className="dpx-topics">
            {topics.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        )}
      </span>
    </li>
  )
}

/** Mini-Leiste eines Tages für den Wochenblick (06:00–03:00). */
function MiniBar({ day }: { day: PlanDay }) {
  const S = 360
  const SPAN = 21 * 60
  const T = (m: number) => Math.max(0, Math.min(SPAN, m - S))
  return (
    <div className="dpx-mini" aria-hidden>
      {day.blocks
        .filter((b) => b.kind !== 'break' && b.kind !== 'commute' && T(b.end) > T(b.start))
        .map((b) => (
          <i
            key={`${b.start}-${b.kind}-${b.title}`}
            className={`dr-blk is-${b.kind}`}
            style={{ left: `${(T(b.start) / SPAN) * 100}%`, width: `${((T(b.end) - T(b.start)) / SPAN) * 100}%` }}
          />
        ))}
    </div>
  )
}

export default function DayPlanSection() {
  const { data, loading, error, reload } = useApi<DayPlanData>('/api/dayplan', 5 * 60 * 1000)
  const [sel, setSel] = useState(0)
  const home = useRef<(() => void) | null>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(nowMinutes)
  useEffect(() => {
    const t = setInterval(() => setNow(nowMinutes()), 60_000)
    return () => clearInterval(t)
  }, [])

  const days = data?.days ?? []
  const day = days[Math.min(sel, days.length - 1)]

  if (!day) {
    return (
      <PageSection title="Tagesplan" icon={ClockIcon}>
        <div className="state">{loading ? 'Lädt …' : error ? 'Tagesplan gerade nicht erreichbar.' : 'Kein Tagesplan vorhanden.'}</div>
      </PageSection>
    )
  }

  const isToday = day.inDays === 0
  const rows = agenda(day)
  const clashing = new Set(day.warnings.map((w) => w.event))
  const firstNext = isToday ? rows.find((b) => b.start > now && b.kind !== 'free') : undefined
  const state = (b: PlanBlock): 'past' | 'now' | 'next' | '' =>
    !isToday ? '' : b.end <= now ? 'past' : b.start <= now ? 'now' : b === firstNext ? 'next' : ''
  // „parallel“ nur für echte Vorhaben, die mit Unterricht/anderen Vorhaben kollidieren.
  const MAIN = ['school', 'event', 'gym', 'work', 'study']
  const parallelOf = (b: PlanBlock, i: number) =>
    MAIN.includes(b.kind) && rows.some((o, j) => j !== i && MAIN.includes(o.kind) && o.start < b.end && b.start < o.end)
  const ahead = (data?.warnings ?? []).filter((w) => w.date !== day.date)
  const sleepGap = day.bedtime.expectedSleepMs - day.bedtime.sleepTargetMs
  const select = (i: number) => {
    setSel(i)
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <PageSection
      title="Tagesplan"
      icon={ClockIcon}
      note={data?.ignoredFamilyEvents ? `${data.ignoredFamilyEvents} Familientermine ohne „Lauri“ ausgeblendet` : undefined}
    >
      <div className="dpx" ref={topRef}>
        <div className="dpx-bar">
          <DayPills days={days} sel={sel} onSelect={setSel} />
          <button className="dr-now" onClick={() => home.current?.()}>
            {isToday ? 'Jetzt' : 'Aufstehen'}
          </button>
        </div>

        <article className="card dpx-hero">
          <div className="dpx-hero__head">
            <h3 className="dpx-hero__title">{longDate(day)}</h3>
            <span className="sec__note">
              {day.schoolDay ? `Schultag${day.week ? ` · ${day.week}-Woche` : ''}` : day.breakName ?? 'Schulfrei'}
            </span>
            {day.chips.map((c) => (
              <span key={c.title} className={`sx-tag ${c.kind === 'exam' ? 'is-down' : ''}`}>
                {c.title}
              </span>
            ))}
          </div>

          <div className="dpx-facts">
            <div className="dpx-fact">
              <span className="dpx-fact__l">Aufstehen</span>
              <span className="dpx-fact__v num">{day.wake.time}</span>
              <span className="dpx-fact__n">{day.wake.why}</span>
            </div>
            <div className="dpx-fact">
              <span className="dpx-fact__l">Schule</span>
              <span className="dpx-fact__v num">{day.school ? `${day.school.start}–${day.school.end}` : 'frei'}</span>
              <span className="dpx-fact__n">
                {!day.school
                  ? day.breakName ?? 'kein Unterricht'
                  : day.school.start !== day.school.regularStart || day.school.end !== day.school.regularEnd
                    ? `regulär ${day.school.regularStart}–${day.school.regularEnd}`
                    : 'wie im Stundenplan'}
              </span>
            </div>
            <div className="dpx-fact">
              <span className="dpx-fact__l">Ins Bett</span>
              <span className="dpx-fact__v num">{day.bedtime.time}</span>
              <span className="dpx-fact__n">Wecker danach {day.bedtime.nextWake}</span>
            </div>
            <div className="dpx-fact">
              <span className="dpx-fact__l">Schlaf</span>
              <span className="dpx-fact__v num">{hm(day.bedtime.expectedSleepMs)}</span>
              <span className="dpx-fact__n" style={sleepGap < -15 * 60000 ? { color: 'var(--down)' } : undefined}>
                Ziel {hm(day.bedtime.sleepTargetMs)}
              </span>
            </div>
          </div>

          <DayRuler blocks={rulerBlocks(day)} bedtime={day.bedtime.min} isToday={isToday} startAt={day.wake.min} homeRef={home} />

          <div className="dpx-budget">
            {budget(day).map((x) => (
              <span key={x.kind} className={`dpx-chip is-${x.kind}`}>
                <i className={`dr-blk is-${x.kind}`} />
                {x.label} <b className="num">{dur(x.min)}</b>
              </span>
            ))}
          </div>
        </article>

        <div className="dpx-grid">
          <article className="card dpx-agenda">
            <div className="card__head">
              <h3 className="card__title">Ablauf</h3>
              <span className="sec__note">{rows.filter((b) => b.kind !== 'free').length} Blöcke</span>
            </div>
            <ol className="dpx-rows">
              <li className="dpx-row is-sleep is-edge">
                <span className="dpx-row__time num">
                  <b>{day.wake.time}</b>
                </span>
                <span className="dpx-row__bar" aria-hidden />
                <span className="dpx-row__body">
                  <span className="dpx-row__top">
                    <span className="dpx-row__title">Aufstehen</span>
                  </span>
                  <span className="dpx-row__info">{day.wake.why}</span>
                </span>
              </li>
              {rows.map((b, i) => (
                <AgendaRow
                  key={`${b.start}-${b.kind}-${b.title}`}
                  b={b}
                  state={state(b)}
                  now={now}
                  parallel={parallelOf(b, i)}
                  clash={clashing.has(b.title) && (b.kind === 'event' || b.kind === 'gym' || b.kind === 'work')}
                />
              ))}
              <li className="dpx-row is-sleep is-edge">
                <span className="dpx-row__time num">
                  <b>{day.bedtime.time}</b>
                </span>
                <span className="dpx-row__bar" aria-hidden />
                <span className="dpx-row__body">
                  <span className="dpx-row__top">
                    <span className="dpx-row__title">Ins Bett</span>
                  </span>
                  <span className="dpx-row__info">
                    Ziel {hm(day.bedtime.sleepTargetMs)} Schlaf · Wecker {day.bedtime.nextWake}
                  </span>
                </span>
              </li>
            </ol>
          </article>

          <div className="dpx-side">
            {data?.ai && <AiCoach day={day} ai={data.ai} onReload={reload} />}

            <article className="card">
              <div className="card__head">
                <h3 className="card__title">Warnungen</h3>
                <span className="sec__note">{day.warnings.length ? `${day.warnings.length} heute` : 'keine'}</span>
              </div>
              {day.warnings.length === 0 ? (
                <p className="sx-meta">Kein Termin sprengt diesen Tag.</p>
              ) : (
                <ul className="dp-list dpx-list">
                  {day.warnings.map((w) => (
                    <li key={w.text} className="dp-item is-warn">
                      <i />
                      <span>{w.text}</span>
                    </li>
                  ))}
                </ul>
              )}
              {ahead.length > 0 && (
                <>
                  <span className="dpx-sub">An anderen Tagen</span>
                  <ul className="dp-list dpx-list">
                    {ahead.map((w) => (
                      <li key={`${w.date}-${w.text}`} className="dp-item is-ahead">
                        <i />
                        <button onClick={() => select(days.findIndex((d) => d.date === w.date))}>
                          <b>{w.inDays === 1 ? 'Morgen' : days.find((d) => d.date === w.date)?.weekday ?? w.label}:</b> {w.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </article>

            <article className="card">
              <div className="card__head">
                <h3 className="card__title">Hinweise</h3>
                <span className="sec__note">{day.notes.length || 'keine'}</span>
              </div>
              {day.notes.length === 0 ? (
                <p className="sx-meta">Nichts Besonderes – der Tag läuft nach Routine.</p>
              ) : (
                <ul className="dpx-notes">
                  {day.notes.map((n) => (
                    <li key={n.title} className={`dp-item is-${n.kind}`}>
                      <i />
                      <span>
                        <b>{n.title}</b>
                        <span className="dpx-note__d">{n.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </div>
        </div>

        <article className="card">
          <div className="card__head">
            <h3 className="card__title">Die nächsten Tage</h3>
            <span className="sec__note">06:00–03:00</span>
          </div>
          <ul className="dpx-week">
            {days.map((d, i) => (
              <li key={d.date}>
                <button className={`dpx-wrow ${i === sel ? 'is-on' : ''}`} onClick={() => select(i)}>
                  <span className="dpx-wrow__d">
                    <b>{d.inDays === 0 ? 'Heute' : d.inDays === 1 ? 'Morgen' : d.weekday}</b>
                    <span className="sx-meta num">{Number(d.date.slice(8))}.{Number(d.date.slice(5, 7))}.</span>
                  </span>
                  <MiniBar day={d} />
                  <span className="dpx-wrow__t num">
                    <span>↑ {d.wake.time}</span>
                    <span>{d.school ? `${d.school.start}–${d.school.end}` : 'frei'}</span>
                    <span>↓ {d.bedtime.time}</span>
                  </span>
                  {d.warnings.length > 0 && <i className={`dp-dot is-${d.warnings[0].level}`} aria-label="Warnung" />}
                </button>
              </li>
            ))}
          </ul>
        </article>
      </div>
    </PageSection>
  )
}
