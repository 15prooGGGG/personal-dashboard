// ===========================================================================
// Welche Termine aus dem Schulkalender-Abo (Schulportal Hessen) betreffen
// Lauri? Das Portal liefert eigene Klausuren, aber auch Termine der ganzen
// Schule (Ausflug 5b, Praktikum Jg. 9, Berufsberatung, Konzerte …).
// Regel (von Lauri gewünscht, 01.12.2026: „nur relevante Termine“):
//   1. Nennt der Titel die eigene Stufe (Q1/Q2) → relevant.
//   2. Nennt er eine andere Stufe/Klasse → nicht relevant.
//   3. Sonst nach Kategorie: Klausuren, Ferien, Studientage, A/B-Woche und
//      Fixtermine, die den Schultag ändern (Feiertag, Unterrichtsschluss,
//      Zeugnisse) → relevant. Alles andere (Fristen, Veranstaltungen,
//      Infotermine) → nicht relevant.
// Stufen per Env SCHOOL_GROUPS (Standard „Q1,Q2“ fürs Schuljahr 2026/27).
// ===========================================================================

const OTHER_GROUP =
  /\b(?:\d{1,2}[a-z]|klasse\s*\d+|jahrgang\s*\d+|jgst\.?\s*\d+|e-?phase|e-?vlk|e[12]|q[1-4])\b/i
const RELEVANT_CATEGORY = /^(arbeiten|ferien|studientag)$/i
const WEEK_MARK = /^[AB]-Woche\b/i
// Abiturtermine der Abschlussstufe (Reifezeugnisse) betreffen Lauri (Q1/Q2) nicht.
const ABI_ONLY = /reifezeugnis|abitur/i
const DAY_CHANGING =
  /feiertag|neujahr|karfreitag|oster|pfingst|himmelfahrt|fronleichnam|einheit|heilig|silvester|tag der arbeit|reformation|unterrichtsschluss|unterrichtsende|unterrichtsfrei|zeugnis|ferientag/i

export function parseGroups(raw) {
  const list = String(raw || 'Q1,Q2')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return list.length ? list : ['Q1', 'Q2']
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * @param {{ title?: string, categories?: string[] | string }} ev
 * @param {string[]} groups  eigene Stufen, z. B. ['Q1', 'Q2']
 */
export function isRelevantSchoolEvent(ev, groups = ['Q1', 'Q2']) {
  const title = String(ev.title || '').trim()
  const cats = [].concat(ev.categories || []).map((c) => String(c).trim())

  const own = new RegExp(`\\b(?:${groups.map(escape).join('|')})\\b`, 'i')
  if (own.test(title)) return true
  if (OTHER_GROUP.test(title)) return false

  if (ABI_ONLY.test(title)) return false
  if (WEEK_MARK.test(title)) return true
  if (cats.some((c) => RELEVANT_CATEGORY.test(c))) return true
  if (cats.some((c) => /^fixtermin$/i.test(c))) return DAY_CHANGING.test(title)
  return false
}
