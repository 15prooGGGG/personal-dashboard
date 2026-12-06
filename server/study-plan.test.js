import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTopics, setTopic, scheduleStudy } from './study-plan.js'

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

// ---- Stabilität: geplante Blöcke bleiben stehen ------------------------------------
// Zustand so merken, wie buildStudyPlan() ihn speichert.
const persist = (res) => ({ blocks: res.blocks.map(({ past, eve, ...b }) => b), skipped: res.skipped })
const pick = (b) => ({ date: b.date, start: b.start, end: b.end, topic: b.topic })
const at = (nowMin, days = dates.map((d) => day(d))) => ({ today: days[0].date, nowMin, days })
const gk = [{ date: '2026-10-23', subject: 'Englisch', kind: 'GK' }]
const lk = [{ date: '2026-10-23', subject: 'Mathematik', kind: 'LK' }]
const noOverlap = (blocks) => {
  for (const a of blocks)
    for (const b of blocks)
      if (a !== b && a.date === b.date) assert.ok(a.end <= b.start || b.end <= a.start, `${a.date} ${a.start}–${a.end} / ${b.start}–${b.end}`)
}

test('Stabil: dieselbe Planung 30 Min später – heutiger Block bleibt', () => {
  // Heute erst ab 13:30 frei; um 13:00 geplant → 13:40, um 13:30 neu gerechnet
  // käme „jetzt + 15“ = 13:45 heraus. Der gespeicherte Block bleibt bei 13:40.
  const days = dates.map((d, i) => day(d, i === 0 ? [[13 * 60 + 30, 20 * 60]] : undefined))
  const first = scheduleStudy({ plan: at(13 * 60, days), exams: gk })
  const todayBlock = first.blocks.find((b) => b.date === dates[0])
  assert.equal(todayBlock.start, '13:40')
  const later = scheduleStudy({ plan: at(13 * 60 + 30, days), exams: gk, state: persist(first) })
  assert.deepEqual(later.blocks.map(pick), first.blocks.map(pick))
  assert.ok(!later.blocks.some((b) => b.moved))
})

test('Stabil: Block beginnt – künftige Tage bleiben unverändert', () => {
  const topics = ['A', 'B', 'C', 'D', 'E'].map((text) => ({ text, done: false }))
  const first = scheduleStudy({ plan: at(8 * 60), exams: lk, topicsOf: () => topics })
  const started = first.blocks.find((b) => b.date === dates[0])
  const now = toMinT(started.start) + 10
  const later = scheduleStudy({ plan: at(now), exams: lk, state: persist(first), topicsOf: () => topics })
  const future = (r) => r.blocks.filter((b) => b.date > dates[0]).map(pick)
  assert.deepEqual(future(later), future(first))
  assert.ok(later.blocks.find((b) => b.date === dates[0] && b.start === started.start).past)
  assert.equal(later.summary[0].doneMin, toMinT(started.end) - toMinT(started.start))
})

test('Stabil: neuer Termin in der Lücke – nur dieser Block wird versetzt', () => {
  const first = scheduleStudy({ plan: at(8 * 60), exams: gk })
  const hit = first.blocks.find((b) => b.date === dates[1])
  // Termin 14:30–15:30 am zweiten Tag: Lücken 14:00–14:30 und 15:30–20:00
  const days = dates.map((d, i) => day(d, i === 1 ? [[14 * 60, 14 * 60 + 30], [15 * 60 + 30, 20 * 60]] : undefined))
  const later = scheduleStudy({ plan: at(8 * 60 + 30, days), exams: gk, state: persist(first) })
  const moved = later.blocks.filter((b) => b.moved)
  assert.equal(moved.length, 1)
  assert.equal(moved[0].date, hit.date)
  assert.equal(moved[0].start, '15:40', 'so nah wie möglich an der alten Zeit')
  assert.equal(moved[0].end, clockT(toMinT('15:40') + toMinT(hit.end) - toMinT(hit.start)))
  const rest = (r) => r.blocks.filter((b) => b.date !== hit.date).map(pick)
  assert.deepEqual(rest(later), rest(first))
  // Nächster Lauf: der versetzte Block bleibt, wo er jetzt ist.
  const again = scheduleStudy({ plan: at(9 * 60, days), exams: gk, state: persist(later) })
  assert.deepEqual(again.blocks.map(pick), later.blocks.map(pick))
})

test('Stabil: begonnener Block belegt seine Zeit – keine Überlappung', () => {
  // Alter Zustand: nur der laufende Block ist gemerkt (so entstanden die Doppelungen).
  const running = { examId: '2026-10-23-mathematik', date: dates[0], start: '14:10', end: '15:25', title: 'Mathe' }
  const r = scheduleStudy({ plan: at(14 * 60 + 30), exams: lk, state: { blocks: [running], skipped: [] } })
  const today = r.blocks.filter((b) => b.date === dates[0])
  assert.ok(today.length >= 2, 'Rest des Tages wird genutzt')
  noOverlap(r.blocks)
  for (const b of today.filter((b) => !b.past)) assert.ok(b.start >= '15:35', b.start)
  // Und mit vollem Zustand nach erneutem Lauf genauso.
  const first = scheduleStudy({ plan: at(8 * 60), exams: lk })
  const later = scheduleStudy({ plan: at(14 * 60 + 20), exams: lk, state: persist(first) })
  noOverlap(later.blocks)
})

test('Stabil: Streichen versetzt den Block, Zurückholen setzt ihn zurück', async () => {
  const os = await import('node:os')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'study-'))
  process.env.DATA_DIR = tmp
  process.env.VAULT_DIR = tmp
  const sp = await import('./study-plan.js?skip-test')
  try {
    const first = sp.scheduleStudy({ plan: at(8 * 60), exams: gk })
    const hit = first.blocks.find((b) => b.date === dates[1])
    fs.writeFileSync(path.join(tmp, 'study-plan.json'), JSON.stringify(persist(first)))
    sp.setSkipped({ date: hit.date, start: hit.start, end: hit.end, skip: true })
    const skippedRun = sp.scheduleStudy({ plan: at(8 * 60 + 5), exams: gk, state: sp.loadState() })
    const day2 = skippedRun.blocks.filter((b) => b.date === hit.date)
    assert.equal(day2.length, 1)
    assert.ok(day2[0].moved)
    assert.ok(day2[0].start >= hit.end, `${day2[0].start} nach dem gestrichenen Block`)
    assert.equal(skippedRun.summary[0].plannedMin, first.summary[0].plannedMin)
    fs.writeFileSync(path.join(tmp, 'study-plan.json'), JSON.stringify(persist(skippedRun)))
    sp.setSkipped({ date: hit.date, start: hit.start, end: hit.end, skip: false })
    const back = sp.scheduleStudy({ plan: at(8 * 60 + 10), exams: gk, state: sp.loadState() })
    assert.deepEqual(back.blocks.map(pick), first.blocks.map(pick))
    assert.ok(!back.blocks.some((b) => b.moved))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Stabil: Thema bleibt am Block, wenn ein fremdes Thema abgehakt wird', () => {
  const names = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
  const topics = (done = []) => names.map((text) => ({ text, done: done.includes(text) }))
  const first = scheduleStudy({ plan: at(8 * 60), exams: lk, topicsOf: () => topics() })
  const owner = first.blocks.find((b) => b.topic?.split(' · ').includes('T1'))
  const later = scheduleStudy({ plan: at(8 * 60 + 30), exams: lk, state: persist(first), topicsOf: () => topics(['T1']) })
  for (const [i, b] of later.blocks.entries()) {
    const was = first.blocks[i]
    assert.equal(b.start, was.start)
    if (was === owner) {
      const rest = was.topic.split(' · ').filter((t) => t !== 'T1')
      if (rest.length) assert.equal(b.topic, rest.join(' · '))
      else assert.ok(!first.blocks.some((x) => x !== owner && x.topic?.includes(b.topic)), 'neues Thema hing noch an keinem Block')
    } else assert.equal(b.topic, was.topic, `${b.date} ${b.start}`)
  }
  // Komplett abgehakter Abschnitt: nur dieser Block bekommt den nächsten freien.
  const sections = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10'].map((section) => ({ text: section.toLowerCase(), done: false, section }))
  const r1 = scheduleStudy({ plan: at(8 * 60), exams: lk, topicsOf: () => sections.slice(0, 4) })
  const hasS1 = (b) => !!b.topic?.split(' · ').includes('S1')
  const doneS1 = sections.map((t) => (t.section === 'S1' ? { ...t, done: true } : t))
  const r2 = scheduleStudy({ plan: at(8 * 60 + 10), exams: lk, state: persist(r1), topicsOf: () => doneS1.slice(0, 5) })
  for (const [i, b] of r2.blocks.entries()) {
    const was = r1.blocks[i]
    assert.equal(b.start, was.start)
    if (!hasS1(was)) assert.equal(b.topic, was.topic)
    else assert.ok(!hasS1(b), b.topic)
  }
  assert.ok(r2.blocks.some((b) => b.topic?.includes('S5')), 'neuer Abschnitt S5 landet am frei gewordenen Block')
})

test('Stabil: Überschuss wird vom spätesten Block abgebaut, Vorabend zuletzt', () => {
  const id = '2026-10-23-englisch'
  const blk = (date, start, end) => ({ examId: id, date, start, end, title: 'Englisch' })
  const state = {
    blocks: [
      blk('2026-10-18', '10:00', '12:00'), // gelernt: 120
      blk('2026-10-19', '14:10', '15:10'),
      blk('2026-10-20', '14:10', '15:10'),
      blk('2026-10-21', '14:10', '15:10'),
      blk('2026-10-22', '14:10', '14:55') // Vorabend
    ],
    skipped: []
  }
  // 120 + 225 = 345 > 240 + 30 → erst 21., dann 20. weg (225 ≤ 270)
  const r = scheduleStudy({ plan: at(8 * 60), exams: gk, state })
  const future = r.blocks.filter((b) => !b.past).map((b) => `${b.date} ${b.start}`)
  assert.deepEqual(future, ['2026-10-19 14:10', '2026-10-22 14:10'])
  assert.equal(r.summary[0].doneMin + r.summary[0].plannedMin, 225)
})

function toMinT(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}
function clockT(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
}
