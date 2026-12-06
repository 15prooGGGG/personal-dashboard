// ===========================================================================
// Klausur-Lernplan: Themen je Klausur + automatisch verteilte Lernblöcke.
// ---------------------------------------------------------------------------
// Themen: Je Klausur legt das Dashboard im Vault eine Notiz
//   „03 Bereiche/Schule & Abitur/Lernpläne/Lernplan <Fach> <TT.MM.JJJJ>.md“
// an. Lauri trägt die Themen dort als Checkliste ein („- [ ] Integral“);
// abgehakte Punkte zählen als Fortschritt. Abhaken geht auch im Dashboard –
// dann schreibt der Server die Notiz zurück (nur dieser Ordner ist im
// Container beschreibbar, siehe docker-compose.yml).
//
// Blöcke: Rückwärts von der Klausur – LK ≈ 8 h in den 10 Tagen davor, GK ≈ 4 h
// in 7 Tagen. Verteilt wird gleichmäßig auf die verbleibenden Tage, nur in
// freie Lücken des Tagesplans (Freistunden zählen), höchstens 2 Blöcke und
// 3 h pro Tag, am Vorabend nur eine kurze Wiederholung. Gestrichene Blöcke
// gelten als belegt, die Zeit rutscht in die nächste freie Lücke.
// Alle Blöcke werden in data/study-plan.json gemerkt. Begonnene zählen als
// gelernt und belegen ihre Zeit; künftige bleiben stehen (Tag, Zeit, Thema),
// solange sie gültig sind – nur was nicht mehr passt, wird versetzt (moved).
// ===========================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const VAULT_DIR = process.env.VAULT_DIR || path.resolve(__dirname, '../vault')
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../data')
const STATE_FILE = path.join(DATA_DIR, 'study-plan.json')
export const NOTE_DIR = path.join('03 Bereiche', 'Schule & Abitur', 'Lernpläne')

const H = 60
export const RULES = {
  LK: { budgetMin: 8 * H, windowDays: 10, topicsDays: 14 },
  GK: { budgetMin: 4 * H, windowDays: 7, topicsDays: 10 }
}
const MAX_PER_DAY = 2
const MAX_MIN_PER_DAY = 3 * H
const BLOCK_MAX = 2 * H
const BLOCK_MIN = 45
const EVE_MIN = 45 // Vorabend: nur kurz wiederholen
const BUFFER = 10 // Luft zu Schule, Gym, Terminen
const WIND_DOWN = 30 // vor der Schlafenszeit nicht mehr lernen
const AFTER_WAKE = H // an freien Tagen erst nach dem Wachwerden
const NOTE_AHEAD_DAYS = 28 // so früh wird die Themen-Notiz angelegt

const SHORT = { Mathematik: 'Mathe', Politikwissenschaft: 'Powi', Religionslehre: 'Reli' }
export const shortName = (s) => SHORT[s] ?? s
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
export const examId = (e) => `${e.date}-${slug(e.subject)}`
export const levelOf = (e) => (/LK/i.test(e.kind) ? 'LK' : 'GK')
const ddmm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`
const addDays = (d, n) => {
  const [y, m, dd] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10)
}
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)
const clock = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number)
  return h * 60 + m
}
const ceil5 = (m) => Math.ceil(m / 5) * 5
const floor5 = (m) => Math.floor(m / 5) * 5
const floor15 = (m) => Math.floor(m / 15) * 15

// ---- Themen-Notizen ----------------------------------------------------------
export const notePath = (e) => path.join(NOTE_DIR, `Lernplan ${e.subject} ${ddmm(e.date)}${e.date.slice(0, 4)}.md`)

const TASK = /^(\s*[-*]\s+\[)( |x|X)(\]\s+)(.*\S)\s*$/
const HEADING = /^#{2,6}\s+(.+?)\s*$/
// Überschriften unter „## Themen“ gliedern die Liste in Abschnitte – die
// landen als Lernblock-Thema im Plan (statt einzelner Spiegelstriche).
export function parseTopics(md) {
  let section = null
  const out = []
  for (const line of md.split('\n')) {
    const h = line.match(HEADING)
    if (h) {
      section = /^themen$/i.test(h[1]) ? null : h[1]
      continue
    }
    const m = line.match(TASK)
    if (m) out.push({ text: m[4].trim(), done: m[2] !== ' ', section })
  }
  return out
}

/** Setzt das n-te Thema (Zählung wie parseTopics) auf erledigt/offen. */
export function setTopic(md, index, done) {
  let n = -1
  return md
    .split('\n')
    .map((l) => {
      const m = l.match(TASK)
      if (!m || ++n !== index) return l
      return `${m[1]}${done ? 'x' : ' '}${m[3]}${m[4]}`
    })
    .join('\n')
}

function noteTemplate(e) {
  const r = RULES[levelOf(e)]
  return `---
tags: [schule, lernplan]
klausur: ${e.date}
fach: ${e.subject}
kurs: ${e.kind}
---

# Lernplan ${e.subject} ${ddmm(e.date)}

Klausur am ${ddmm(e.date)}${e.date.slice(0, 4)} (${e.kind}). Themen als Checkliste eintragen, eine Zeile pro Thema.
Das Dashboard zählt abgehakte Punkte als Fortschritt und schreibt sie in die Lernblöcke.
Themen bis ${ddmm(addDays(e.date, -r.topicsDays))} eintragen.

## Themen
- [ ]
`
}

/** Notiz anlegen, Datei-Besitzer wie der Ordner (Syncthing läuft als Nutzer). */
function writeNote(abs, text) {
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
  try {
    const st = fs.statSync(path.dirname(abs))
    fs.chownSync(abs, st.uid, st.gid)
  } catch {
    // ohne Root-Rechte (lokal) egal
  }
}

function readNote(e, today, create) {
  const rel = notePath(e)
  const abs = path.join(VAULT_DIR, rel)
  if (!fs.existsSync(abs) && create && daysBetween(today, e.date) <= NOTE_AHEAD_DAYS) {
    try {
      writeNote(abs, noteTemplate(e))
    } catch (err) {
      console.error('study note create:', err.message)
    }
  }
  if (!fs.existsSync(abs)) return { rel, exists: false, topics: [] }
  return { rel, exists: true, topics: parseTopics(fs.readFileSync(abs, 'utf8')) }
}

export function toggleTopic(exam, index, done) {
  const abs = path.join(VAULT_DIR, notePath(exam))
  const md = fs.readFileSync(abs, 'utf8')
  const next = setTopic(md, index, done)
  if (next !== md) writeNote(abs, next)
  return parseTopics(next)
}

// ---- Zustand (vergangene + gestrichene Blöcke) --------------------------------
export function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    return { blocks: s.blocks ?? [], skipped: s.skipped ?? [] }
  } catch {
    return { blocks: [], skipped: [] }
  }
}
function saveState(state) {
  const text = JSON.stringify(state, null, 2)
  try {
    if (fs.existsSync(STATE_FILE) && fs.readFileSync(STATE_FILE, 'utf8') === text) return
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(STATE_FILE, text)
  } catch (err) {
    console.error('study state save:', err.message)
  }
}

export function setSkipped({ date, start, end, skip }) {
  const state = loadState()
  const same = (s) => s.date === date && s.start === start
  state.skipped = state.skipped.filter((s) => !same(s))
  if (skip) state.skipped.push({ date, start, end })
  else {
    // Zurückholen: der wegen des Streichens versetzte Block kommt wieder an
    // seinen alten Platz (passt er dort nicht mehr, versetzt ihn die Planung).
    const id = `${date}T${start}`
    state.blocks = state.blocks.map((b) => {
      if (b.from !== id) return b
      const { moved, from, ...rest } = b
      return { ...rest, date, start, end }
    })
  }
  saveState(state)
}

// ---- Verteilung ------------------------------------------------------------------
// Ein geplanter Block bleibt, wo er ist (Tag, Zeit, Thema), solange er gültig
// ist. Neu gerechnet wird nur, was fehlt: ungültig gewordene Blöcke werden
// einzeln versetzt (moved), das restliche Budget kommt in die freien Lücken.

/** Schneidet [start, end] plus Puffer aus den Lücken heraus. */
function cutSlots(slots, start, end, pad = BUFFER) {
  const out = []
  for (const p of slots) {
    if (end + pad <= p.start || start - pad >= p.end) {
      out.push(p)
      continue
    }
    for (const q of [
      { start: p.start, end: floor5(start - pad) },
      { start: ceil5(end + pad), end: p.end }
    ]) {
      if (q.end - q.start >= 30) out.push(q)
    }
  }
  return out.sort((a, b) => a.start - b.start)
}

/**
 * Freie Lücken eines Tages (Minuten), ohne Puffer, belegte Zeiten (gestrichene
 * und begonnene Blöcke) und alles vor minStart.
 */
function freeSlots(day, { minStart = 0, busy = [] }) {
  const bed = day.bedtime.min
  let out = []
  for (const b of day.blocks) {
    if (b.kind !== 'free') continue
    let start = b.start + BUFFER
    const end = Math.min(b.end - BUFFER, bed - WIND_DOWN)
    // Freier Tag: erste Lücke beginnt beim Aufwachen – erst mal ankommen.
    if (b.start <= day.wake.min) start = Math.max(start, day.wake.min + AFTER_WAKE)
    start = Math.max(start, minStart)
    const s = ceil5(start)
    const e = floor5(end)
    if (e - s >= 30) out.push({ start: s, end: e })
  }
  for (const x of busy) out = cutSlots(out, x.start, x.end)
  return out.sort((a, b) => a.start - b.start)
}

const span = (b) => ({ start: toMin(b.start), end: toMin(b.end) })
const lenOf = (b) => toMin(b.end) - toMin(b.start)
const overlaps = (a, b) => a.start < b.end && b.start < a.end
const byTime = (a, b) => (a.date + a.start).localeCompare(b.date + b.start)
const TOPIC_SEP = ' · '
const EVE_TOPIC = 'kurz wiederholen'

/** Offene Lerneinheiten: Abschnitte, ohne Abschnitte einzelne Themen. */
function unitsOf(topics) {
  const open = topics.filter((t) => !t.done)
  return open.some((t) => t.section) ? [...new Set(open.map((t) => t.section ?? 'Sonstiges'))] : open.map((t) => t.text)
}

/** Verteilt Einheiten der Reihe nach auf Blöcke (wie früher für alle Blöcke). */
function spread(blocks, units) {
  blocks.forEach((b, i) => {
    if (!units.length) return
    const from = Math.floor((i * units.length) / blocks.length)
    const to = Math.max(from + 1, Math.floor(((i + 1) * units.length) / blocks.length))
    b.topic = units.slice(from, to).join(TOPIC_SEP)
  })
}

/**
 * @param {object} input
 * @param {object} input.plan    buildDayPlan() OHNE geplante Lernblöcke
 * @param {Array}  input.exams   getExams().exams
 * @param {object} [input.state] loadState()
 * @param {Function} [input.topicsOf] (exam) → [{ text, done }]
 */
export function scheduleStudy({ plan, exams, state = { blocks: [], skipped: [] }, topicsOf = () => [] }) {
  const today = plan.today
  const nowMin = plan.nowMin
  const isPast = (b) => b.date < today || (b.date === today && toMin(b.start) <= nowMin)
  // Was schon begonnen hat, bleibt stehen und zählt als gelernt.
  const past = state.blocks.filter(isPast)
  const skipped = state.skipped.filter((s) => s.date >= today)
  const hitsSkip = (b) => skipped.some((s) => s.date === b.date && overlaps(span(s), span(b)))

  const upcoming = exams.filter((e) => e.date > today).map((e) => ({ ...e, id: examId(e), level: levelOf(e) }))
  const examById = new Map(upcoming.map((e) => [e.id, e]))
  const dayByDate = new Map(plan.days.map((d) => [d.date, d]))
  const windowOf = (e) => addDays(e.date, -RULES[e.level].windowDays)
  const isEve = (date, e) => daysBetween(date, e.date) === 1
  const doneOf = (id) => past.filter((b) => b.examId === id).reduce((a, b) => a + lenOf(b), 0)

  // Belegt pro Tag: gestrichene und begonnene Blöcke (die laufen ja noch).
  const busyOf = (date) => [...skipped.filter((s) => s.date === date), ...past.filter((b) => b.date === date)].map(span)
  const usedByDate = new Map() // date → { n, min }
  const usedOf = (date) => {
    if (!usedByDate.has(date)) {
      const done = past.filter((b) => b.date === date)
      usedByDate.set(date, { n: done.length, min: done.reduce((a, b) => a + lenOf(b), 0) })
    }
    return usedByDate.get(date)
  }

  // 1) Gespeicherte künftige Blöcke prüfen. Lücken dafür OHNE „jetzt + 15“ –
  //    ein heutiger Block wandert nicht mit der Uhr.
  const checkSlots = new Map(plan.days.map((d) => [d.date, freeSlots(d, { busy: busyOf(d.date) })]))
  const pinned = []
  const invalid = []
  const seen = new Set()
  for (const b of state.blocks.filter((b) => !isPast(b)).sort(byTime)) {
    const key = `${b.date}T${b.start}`
    if (seen.has(key)) continue // doppelte Einträge nur einmal
    seen.add(key)
    const e = examById.get(b.examId)
    if (!e) continue // Klausur vorbei oder gelöscht: Block entfällt
    const s = span(b)
    const slots = checkSlots.get(b.date) ?? []
    const inWindow = dayByDate.has(b.date) && b.date >= windowOf(e) && b.date < e.date
    const fits = slots.some((x) => x.start <= s.start && s.end <= x.end)
    const used = usedOf(b.date)
    const limits = used.n < MAX_PER_DAY && used.min + lenOf(b) <= MAX_MIN_PER_DAY
    if (inWindow && fits && !hitsSkip(b) && limits) {
      pinned.push({ ...b, eve: isEve(b.date, e) })
      checkSlots.set(b.date, cutSlots(slots, s.start, s.end))
      used.n++
      used.min += lenOf(b)
    } else {
      invalid.push(b)
    }
  }

  // 2) Überschuss (gelernt + gepinnt > Budget + 30 Min): spätesten gepinnten
  //    Block der Klausur entfernen, den Vorabend zuletzt.
  const kept = []
  for (const e of upcoming) {
    const mine = pinned.filter((b) => b.examId === e.id)
    let total = doneOf(e.id) + mine.reduce((a, b) => a + lenOf(b), 0)
    while (total > RULES[e.level].budgetMin + 30 && mine.length) {
      const study = mine.filter((b) => !b.eve)
      const drop = (study.length ? study : mine).at(-1)
      mine.splice(mine.indexOf(drop), 1)
      total -= lenOf(drop)
    }
    kept.push(...mine)
  }

  // Lücken für alles, was neu gesetzt wird: heute erst ab jetzt + 15.
  usedByDate.clear()
  const slotsByDate = new Map()
  for (const d of plan.days) {
    let slots = freeSlots(d, { minStart: d.date === today ? nowMin + 15 : 0, busy: busyOf(d.date) })
    for (const b of kept.filter((k) => k.date === d.date)) {
      slots = cutSlots(slots, toMin(b.start), toMin(b.end))
      const u = usedOf(d.date)
      u.n++
      u.min += lenOf(b)
    }
    slotsByDate.set(d.date, slots)
  }
  const place = (date, start, len, pad = BUFFER) => {
    slotsByDate.set(date, cutSlots(slotsByDate.get(date) ?? [], start, start + len, pad))
    const u = usedOf(date)
    u.n++
    u.min += len
  }
  const keptMin = (id) => kept.filter((b) => b.examId === id).reduce((a, b) => a + lenOf(b), 0)

  // 3) Ungültig gewordene Blöcke einzeln versetzen: erst am selben Tag so nah
  //    wie möglich an der alten Zeit, sonst in die nächste freie Lücke davor.
  for (const b of invalid) {
    const e = examById.get(b.examId)
    const remaining = RULES[e.level].budgetMin - doneOf(e.id) - keptMin(e.id)
    if (remaining < 30) continue
    const len = Math.min(lenOf(b), Math.max(30, floor15(remaining)))
    const eve = isEve(b.date, e)
    const want = toMin(b.start)
    const days = plan.days.filter((d) => d.date >= b.date && d.date >= windowOf(e) && d.date < e.date && isEve(d.date, e) === eve)
    let spot = null
    for (const d of days) {
      const used = usedOf(d.date)
      if (used.n >= MAX_PER_DAY || used.min + len > MAX_MIN_PER_DAY) continue
      const options = (slotsByDate.get(d.date) ?? [])
        .filter((x) => x.end - x.start >= len)
        .map((x) => (d.date === b.date ? Math.min(Math.max(ceil5(want), x.start), floor5(x.end - len)) : x.start))
      if (!options.length) continue
      const start = d.date === b.date ? options.sort((p, q) => Math.abs(p - want) - Math.abs(q - want))[0] : options[0]
      spot = { date: d.date, start }
      break
    }
    if (!spot) continue // dann übernimmt die Restverteilung (oder es fehlt)
    place(spot.date, spot.start, len)
    kept.push({
      ...b,
      date: spot.date,
      start: clock(spot.start),
      end: clock(spot.start + len),
      eve,
      moved: true,
      // Herkunft, damit „Zurückholen“ eines gestrichenen Blocks ihn wieder hinsetzt
      from: b.from ?? `${b.date}T${b.start}`
    })
  }

  // 4) Nur das fehlende Restbudget neu verteilen (Regeln wie bisher).
  const planned = []
  const summary = []
  for (const e of upcoming) {
    const r = RULES[e.level]
    const first = windowOf(e)
    const doneMin = doneOf(e.id)
    let remaining = Math.max(0, r.budgetMin - doneMin - keptMin(e.id))
    const fresh = []
    const hasEve = () => kept.some((b) => b.examId === e.id && b.eve) || fresh.some((b) => b.eve)

    // Mehrere Durchgänge, bis nichts mehr passt: sonst bliebe nach dem ersten
    // Lauf Budget offen, das erst der nächste Abruf verteilt – der Plan wäre
    // nicht beim ersten Mal fertig.
    for (let pass = 0, before = -1; pass < 4 && remaining >= 30 && remaining !== before; pass++) {
      before = remaining
      for (const day of plan.days) {
        const d = day.date
        if (d < first || d >= e.date || remaining <= 0) continue
        const daysLeft = daysBetween(d, e.date) // Tage bis zur Klausur inkl. heute
        const eve = daysLeft === 1
        if (eve && hasEve()) continue
        let want = eve ? Math.min(remaining, EVE_MIN) : floor15(Math.max(BLOCK_MIN, remaining / daysLeft + 14))
        want = Math.min(want, remaining)
        const used = usedOf(d)
        while (want >= 30 && used.n < MAX_PER_DAY && used.min < MAX_MIN_PER_DAY) {
          const room = Math.min(want, BLOCK_MAX, MAX_MIN_PER_DAY - used.min)
          const need = Math.min(room, eve ? 30 : BLOCK_MIN)
          const slot = (slotsByDate.get(d) ?? []).find((s) => s.end - s.start >= need)
          if (!slot) break
          const len = floor15(Math.min(room, slot.end - slot.start)) || slot.end - slot.start
          fresh.push({ examId: e.id, date: d, start: clock(slot.start), end: clock(slot.start + len), eve })
          place(d, slot.start, len, 15)
          want -= len
          remaining -= len
        }
      }
    }

    // Themen bleiben am Block. Neu zugeordnet wird nur ein Block, dessen
    // Abschnitt komplett abgehakt wurde oder aus der Notiz verschwunden ist:
    // er bekommt den nächsten offenen Abschnitt, der noch an keinem Block hängt.
    const units = unitsOf(topicsOf(e))
    const mine = [...kept.filter((b) => b.examId === e.id), ...fresh].sort(byTime)
    const study = mine.filter((b) => !b.eve)
    const lost = []
    const bare = []
    for (const b of study) {
      const had = b.topic && b.topic !== EVE_TOPIC ? b.topic.split(TOPIC_SEP) : []
      const still = had.filter((u) => units.includes(u))
      if (still.length) b.topic = still.join(TOPIC_SEP)
      else {
        delete b.topic
        ;(had.length ? lost : bare).push(b)
      }
    }
    const attached = new Set(study.flatMap((b) => (b.topic ? b.topic.split(TOPIC_SEP) : [])))
    for (const b of lost) {
      const next = units.find((u) => !attached.has(u))
      if (!next) break
      b.topic = next
      attached.add(next)
    }
    // Blöcke ohne Thema (neu oder bisher ohne Notiz): freie Abschnitte der
    // Reihe nach. Ist keiner mehr frei, bekommt der Block den Abschnitt, der
    // ihm nach seiner Position unter allen Blöcken zusteht (wie früher).
    const free = units.filter((u) => !attached.has(u))
    if (free.length) spread(bare, free)
    else if (units.length) {
      const byPos = study.map((b) => ({ ...b }))
      spread(byPos, units)
      for (const b of bare) b.topic = byPos[study.indexOf(b)].topic
    }
    for (const b of mine) {
      if (b.eve) b.topic = EVE_TOPIC
      b.title = `${shortName(e.subject)}${b.topic ? `: ${b.topic}` : ''}`
    }
    planned.push(...mine)

    const horizonEnd = plan.days[plan.days.length - 1]?.date ?? today
    const plannedMin = mine.reduce((a, b) => a + lenOf(b), 0)
    summary.push({
      id: e.id,
      budgetMin: r.budgetMin,
      doneMin,
      plannedMin,
      // Fehlt nur, wenn die Klausur im sichtbaren Zeitraum liegt und es nicht reicht.
      missingMin: e.date <= addDays(horizonEnd, 1) ? Math.max(0, r.budgetMin - doneMin - plannedMin) : 0,
      windowStart: first
    })
  }

  const blocks = [...past.map((b) => ({ ...b, past: true })), ...planned].sort(byTime)
  return { blocks, skipped, summary }
}

/** Alles für /api/studyplan und den Tagesplan. Legt fehlende Notizen an. */
export function buildStudyPlan({ plan, exams, create = true }) {
  const today = plan.today
  const notes = new Map()
  const noteOf = (e) => {
    const id = examId(e)
    if (!notes.has(id)) notes.set(id, readNote(e, today, create))
    return notes.get(id)
  }
  const state = loadState()
  const result = scheduleStudy({ plan, exams, state, topicsOf: (e) => noteOf(e).topics })
  // Gemerkt wird alles, was bis heute geplant war – morgen ist es Vergangenheit.
  saveState({
    blocks: result.blocks.filter((b) => b.date >= addDays(today, -60)).map(({ past, eve, ...b }) => b),
    skipped: result.skipped
  })

  const sum = new Map(result.summary.map((s) => [s.id, s]))
  const list = exams
    .filter((e) => e.date > today)
    .map((e) => {
      const id = examId(e)
      const level = levelOf(e)
      const note = noteOf(e)
      const topicsDue = addDays(e.date, -RULES[level].topicsDays)
      return {
        id,
        subject: e.subject,
        short: shortName(e.subject),
        kind: e.kind,
        level,
        date: e.date,
        inDays: daysBetween(today, e.date),
        note: note.rel,
        noteExists: note.exists,
        topics: note.topics,
        topicsDue,
        topicsLate: note.topics.length === 0 && today >= topicsDue,
        ...(sum.get(id) ?? { budgetMin: RULES[level].budgetMin, doneMin: 0, plannedMin: 0, missingMin: 0 })
      }
    })
  return {
    today,
    horizon: plan.days.map((d) => d.date),
    exams: list,
    blocks: result.blocks.map((b) => ({ ...b, id: `${b.date}T${b.start}`, past: !!b.past })),
    skipped: result.skipped
  }
}
