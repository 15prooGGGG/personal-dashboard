import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectCalendars } from './integrations/calendar.js'

const cals = ['Privat', 'Webseiten Business', 'ESS Kalender Schule', 'Stundenplan', 'Familie'].map((displayName) => ({ displayName }))
const names = (list) => list.map((c) => c.displayName)

test('ohne Filter: alle Kalender außer dem Stundenplan-Import', () => {
  assert.deepEqual(names(selectCalendars(cals, { calendarNames: [], ignoreCalendars: ['Stundenplan'] })), [
    'Privat',
    'Webseiten Business',
    'ESS Kalender Schule',
    'Familie'
  ])
})

test('Filterliste: mehrere Teilnamen, Groß/klein egal', () => {
  assert.deepEqual(names(selectCalendars(cals, { calendarNames: ['privat', 'Business'], ignoreCalendars: [] })), [
    'Privat',
    'Webseiten Business'
  ])
})

test('Ignorieren ist exakt: „ESS Kalender Schule“ bleibt bei „Schule“ drin', () => {
  assert.ok(names(selectCalendars(cals, { ignoreCalendars: ['Schule'] })).includes('ESS Kalender Schule'))
})

test('Ignorieren schlägt die Filterliste', () => {
  assert.deepEqual(names(selectCalendars(cals, { calendarNames: ['stunden'], ignoreCalendars: ['Stundenplan'] })), [])
})
