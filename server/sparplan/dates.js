// ===========================================================================
// Datums-Helfer und Xetra-Handelskalender für die Sparplan-Simulation.
// ---------------------------------------------------------------------------
// Alle Daten sind ISO-Strings 'JJJJ-MM-TT' (Kalendertag, keine Uhrzeit). So
// gibt es keine Zeitzonen-Verschiebungen: gerechnet wird intern in UTC.
// ===========================================================================

const DAY = 86400000

export function toDate(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

export function iso(date) {
  return date.toISOString().slice(0, 10)
}

export function addDays(isoDate, n) {
  return iso(new Date(toDate(isoDate).getTime() + n * DAY))
}

export function daysBetween(a, b) {
  return Math.round((toDate(b) - toDate(a)) / DAY)
}

export function ymd(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

// Ostersonntag nach der Gaußschen Osterformel (anonymer gregorianischer Algorithmus).
export function easterSunday(year) {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return ymd(year, month, day)
}

// Reguläre Xetra-Schließtage: Neujahr, Karfreitag, Ostermontag, 1. Mai,
// Heiligabend, 1. + 2. Weihnachtstag, Silvester.
export function xetraHolidays(year) {
  const easter = easterSunday(year)
  return new Set([
    ymd(year, 1, 1),
    addDays(easter, -2),
    addDays(easter, 1),
    ymd(year, 5, 1),
    ymd(year, 12, 24),
    ymd(year, 12, 25),
    ymd(year, 12, 26),
    ymd(year, 12, 31)
  ])
}

export function isTradingDay(isoDate, extraHolidays = []) {
  const wd = toDate(isoDate).getUTCDay()
  if (wd === 0 || wd === 6) return false
  if (xetraHolidays(Number(isoDate.slice(0, 4))).has(isoDate)) return false
  return !extraHolidays.includes(isoDate)
}

// Der Tag selbst, falls Handelstag – sonst der nächste.
export function nextTradingDay(isoDate, extraHolidays = []) {
  let d = isoDate
  for (let i = 0; i < 14; i++) {
    if (isTradingDay(d, extraHolidays)) return d
    d = addDays(d, 1)
  }
  return d
}

// Alter in vollen Jahren an einem Stichtag.
export function ageOn(birthdate, onDate) {
  const [by, bm, bd] = birthdate.split('-').map(Number)
  const [y, m, d] = onDate.split('-').map(Number)
  let age = y - by
  if (m < bm || (m === bm && d < bd)) age--
  return age
}

export function addYears(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number)
  return ymd(y + n, m, d)
}

// Heutiges Datum + Uhrzeit in Berlin, unabhängig von der Container-Zeitzone.
export function berlinToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now)
  const get = (t) => parts.find((p) => p.type === t)?.value ?? ''
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute'))
  }
}
