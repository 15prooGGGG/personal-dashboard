import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isRelevantSchoolEvent, parseGroups } from './school-calendar.js'

const rel = (title, categories) => isRelevantSchoolEvent({ title, categories })

test('eigene Klausuren und Stufe Q1/Q2 sind relevant', () => {
  assert.equal(rel('Deutsch GK 12 Klausur', ['Arbeiten']), true)
  assert.equal(rel('Mathematik LK q1-vog Klausur', ['Arbeiten']), true)
  assert.equal(rel('Studientag Q1', ['Studientag']), true)
  assert.equal(rel('Studienfahrt Weimar-Buchenwald Q2', ['Klassenveranstaltung']), true)
})

test('Termine anderer Klassen/Stufen fliegen raus', () => {
  assert.equal(rel('Ausflug Theater 5b & 5d', ['Wandertag / Lehrausflug']), false)
  assert.equal(rel('9d - Ausflug', ['Schulveranstaltung']), false)
  assert.equal(rel('E-Phase Studientag', ['Studientag']), false)
  assert.equal(rel('Praktikum Jahrgang 9', ['Praktikum']), false)
  assert.equal(rel('Wanderfahrten Jgst. 8 und 10, Q3', ['Veranstaltung sonst.']), false)
})

test('schulweite Fixtermine nur, wenn sie den Schultag ändern', () => {
  assert.equal(rel('Unterrichtsschluss nach der 3. Stunde', ['Fixtermin']), true)
  assert.equal(rel('Heiliger Abend ', ['Fixtermin']), true)
  assert.equal(rel('Halbjahreszeugnisse - Unterrichtsende nach der 3. Stunde', ['Fixtermin']), true)
  assert.equal(rel('Berufsberatung Frau Cesmeci - Anmeldung', ['Fixtermin']), false)
  assert.equal(rel('Tag der offenen Tür', ['Fixtermin']), false)
  assert.equal(rel('Fristende für einen Antrag auf Wechsel des Religions-/Ethikunterrichts', ['Fixtermin']), false)
  assert.equal(rel('Akademische Feier / Ausgabe der Reifezeugnisse', ['Fixtermin']), false)
})

test('Ferien, A/B-Woche, Nachschreibtermine und Konzerte bleiben, sonstige Veranstaltungen nicht', () => {
  assert.equal(rel('Weihnachtsferien Hessen 2026/2027', ['Ferien']), true)
  assert.equal(rel('A-Woche (49.)', []), true)
  assert.equal(rel('Nachschreibtermin 2', ['Klausuren']), true)
  assert.equal(rel('Weihnachtskonzert im Forum der ESS', ['Schulveranstaltung']), true)
  assert.equal(rel('Weihnachtskonzert St. Marien ', ['Veranstaltung sonst.']), true)
  assert.equal(rel('Brettspielnachmittag', ['Schulveranstaltung']), false)
  assert.equal(rel('Theaterfest', ['Schulveranstaltung']), false)
})

test('Stufen per Env einstellbar', () => {
  assert.deepEqual(parseGroups(''), ['Q1', 'Q2'])
  assert.deepEqual(parseGroups('Q3, Q4'), ['Q3', 'Q4'])
  assert.equal(isRelevantSchoolEvent({ title: 'Studientag Q3', categories: ['Studientag'] }, ['Q3', 'Q4']), true)
  assert.equal(isRelevantSchoolEvent({ title: 'Studientag Q1', categories: ['Studientag'] }, ['Q3', 'Q4']), false)
})
