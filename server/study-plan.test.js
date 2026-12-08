import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTopics, setTopic, scheduleStudy } from './study-plan.js'
import { buildDayPlan } from './day-plan.js'

const md = `# Lernplan
- [x] Ableitung
- [ ] Integral
- [ ]
* [ ] Altklausur`

test('Themen: Checkliste lesen, leere Zeilen ignorieren', () => {
  assert.deepEqual(parseTopics(md), [
    { text: 'Ableitung', done: true, section: null },
    { text: 'Integral', done: false, section: null },
    { text: 'Altklausur', done: false, section: null }
  ])
})

test('Themen: n-tes Thema abhaken, Rest bleibt gleich', () => {
  const next = setTopic(md, 2, true)
  assert.equal(next.split('\n')[4], '* [x] Altklausur')
  assert.equal(setTopic(next, 0, false).split('\n')[1], '- [ ] Ableitung')
})

// Tag mit einer freien Lücke 14:00–20:00, Schlafenszeit 22:00
const day = (date, free = [[14 * 60, 20 * 60]]) => ({
  date,
  wake: { min: 6 * 60 + 30 },
  bedtime: { min: 22 * 60 },
  blocks: free.map(([start, end]) => ({ kind: 'free', start, end }))
})
const plan = (dates) => ({ today: dates[0], nowMin: 8 * 60, days: dates.map((d) => day(d)) })
const dates = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23']

test('Verteilung: GK gleichmäßig bis zum Vorabend, Vorabend nur kurz', () => {
  const exams = [{ date: '2026-10-23', subject: 'Englisch', kind: 'GK' }]
  const { blocks, summary } = scheduleStudy({ plan: plan(dates), exams })
  assert.ok(!blocks.some((b) => b.date === '2026-10-23'), 'kein Block am Klausurtag')
  const eve = blocks.filter((b) => b.date === '2026-10-22')
  assert.equal(eve.length, 1)
  assert.equal(eve[0].title, 'Englisch: kurz wiederholen')
  assert.equal(eve[0].start, '14:10')
  assert.equal(eve[0].end, '14:55')
  const total = summary[0].plannedMin
  assert.ok(total >= 4 * 60 - 15 && total <= 4 * 60, `geplant ${total}`)
  for (const b of blocks) assert.ok(b.start >= '14:10' && b.end <= '19:50')
})

test('Verteilung: gestrichene Zeit ist belegt, Block rutscht dahinter', () => {
  const exams = [{ date: '2026-10-21', subject: 'Englisch', kind: 'GK' }]
  const skipped = [{ date: '2026-10-19', start: '14:10', end: '16:10' }]
  const { blocks } = scheduleStudy({ plan: plan(dates), exams, state: { blocks: [], skipped } })
  const first = blocks.find((b) => b.date === '2026-10-19')
  assert.ok(first.start >= '16:20', first.start)
})

test('Verteilung: vergangene Blöcke zählen aufs Budget', () => {
  const exams = [{ date: '2026-10-23', subject: 'Englisch', kind: 'GK' }]
  const done = [{ examId: '2026-10-23-englisch', date: '2026-10-18', start: '10:00', end: '13:00', title: 'Englisch' }]
  const { summary } = scheduleStudy({ plan: plan(dates), exams, state: { blocks: done, skipped: [] } })
  assert.equal(summary[0].doneMin, 180)
  assert.ok(summary[0].plannedMin <= 60)
})

test('Verteilung: Themen landen der Reihe nach in den Blöcken', () => {
  const exams = [{ date: '2026-10-23', subject: 'Mathematik', kind: 'LK + GK' }]
  const topics = [{ text: 'A', done: true }, { text: 'B', done: false }, { text: 'C', done: false }]
  const { blocks } = scheduleStudy({ plan: plan(dates), exams, topicsOf: () => topics })
  const titles = blocks.map((b) => b.title)
  assert.equal(titles[0], 'Mathe: B')
  assert.ok(titles.includes('Mathe: C'))
  assert.ok(!titles.some((t) => t.includes(': A')))
})

test('Verteilung: Abschnitte statt einzelner Themen, alle offenen kommen vor', () => {
  const exams = [{ date: '2026-10-23', subject: 'Mathematik', kind: 'LK' }]
  const topics = [
    { text: 'a', done: true, section: 'Trigo' },
    { text: 'b', done: false, section: 'Trigo' },
    { text: 'c', done: false, section: 'Umkehr' },
    { text: 'd', done: false, section: 'Ketten' },
    { text: 'e', done: false, section: 'Bestand' }
  ]
  const { blocks } = scheduleStudy({ plan: plan(dates), exams, topicsOf: () => topics })
  const text = blocks.map((b) => b.topic).join(' | ')
  for (const s of ['Trigo', 'Umkehr', 'Ketten', 'Bestand']) assert.ok(text.includes(s), text)
  assert.equal(blocks[0].topic.split(' · ')[0], 'Trigo')
})

// ---- Termine haben Vorrang, Mindestlernzeit, stabile Blöcke ------------------

test('Ende-zu-Ende: Lernblöcke weichen einem Business-Termin aus', () => {
  // Samstag 24.10.2026 09:00 Berlin, ohne Schule; Termin 14–17 Uhr Berlin
  const now = new Date('2026-10-24T07:00:00Z')
  const events = [{ title: 'Kunde YAMMY', start: '2026-10-24T12:00:00Z', end: '2026-10-24T15:00:00Z', calendar: 'Webseiten Business', allDay: false }]
  const base = buildDayPlan({ now, days: 3, lessonsOn: () => null, events })
  const exams = [{ date: '2026-10-27', subject: 'Englisch', kind: 'GK' }]
  const { blocks } = scheduleStudy({ plan: base, exams })
  const sat = blocks.filter((b) => b.date === '2026-10-24')
  assert.ok(sat.length > 0, 'am Samstag wird trotzdem gelernt')
  for (const b of sat) assert.ok(b.end <= '13:50' || b.start >= '17:10', `${b.start}–${b.end} kollidiert mit dem Termin`)
})

test('Mindestlernzeit: kein 45-min-Fenster, aber 30 min passen → 30-min-Block', () => {
  const exams = [{ date: '2026-10-21', subject: 'Englisch', kind: 'GK' }]
  const p = plan(dates)
  p.days[0] = day('2026-10-19', [[17 * 60, 17 * 60 + 55]]) // nur 35 min nach Puffer
  const { blocks, summary } = scheduleStudy({ plan: p, exams })
  const mon = blocks.filter((b) => b.date === '2026-10-19')
  assert.equal(mon.length, 1)
  assert.equal(mon[0].start, '17:10')
  assert.equal(mon[0].end, '17:40')
  assert.deepEqual(summary[0].blockedDays, [])
})

test('Termine füllen den Tag: Tag wird als blockiert gemeldet, nicht verdrängt', () => {
  const exams = [{ date: '2026-10-21', subject: 'Englisch', kind: 'GK' }]
  const p = plan(dates)
  p.days[0] = day('2026-10-19', []) // keine freie Lücke
  const { blocks, summary } = scheduleStudy({ plan: p, exams })
  assert.ok(!blocks.some((b) => b.date === '2026-10-19'))
  assert.deepEqual(summary[0].blockedDays, ['2026-10-19'])
})

test('Stabil: neuer Termin verschiebt nur den betroffenen Block, Rest bleibt', () => {
  const exams = [{ date: '2026-10-23', subject: 'Englisch', kind: 'GK' }]
  const first = scheduleStudy({ plan: plan(dates), exams })
  const state = { blocks: first.blocks.map(({ eve, ...b }) => b), skipped: [] }
  // Neuer Termin Di 14–16 Uhr: freie Lücke dort erst ab 16:00
  const p = plan(dates)
  p.days[1] = day('2026-10-20', [[16 * 60, 20 * 60]])
  const second = scheduleStudy({ plan: p, exams, state })
  const key = (b) => `${b.date}T${b.start}-${b.end}`
  const other = (bs) => bs.filter((b) => b.date !== '2026-10-20').map(key)
  assert.deepEqual(other(second.blocks), other(first.blocks))
  const tue = second.blocks.filter((b) => b.date === '2026-10-20')
  assert.ok(tue.length > 0)
  for (const b of tue) assert.ok(b.start >= '16:10', b.start)
})
