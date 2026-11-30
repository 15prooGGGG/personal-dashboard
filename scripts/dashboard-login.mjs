#!/usr/bin/env node
// ===========================================================================
// Login fürs Dashboard einrichten (läuft auf dem Host, nicht im Container).
//
//   node scripts/dashboard-login.mjs            fehlende Schlüssel anlegen
//   node scripts/dashboard-login.mjs --rotate   neues Passwort (+ alte Sitzungen
//                                              ungültig, neuer Runner-Token)
//
// Erzeugt ein zufälliges Passwort, schreibt nur dessen scrypt-Hash plus
// Sitzungs-Secret und Runner-Token in die .env (vorher Sicherung
// .env.bak-postfach) und legt den Klartext in data/DASHBOARD-LOGIN.txt
// (chmod 600) ab. Gibt nie ein Geheimnis auf der Konsole aus.
// Danach: docker compose up -d dashboard (lädt die .env neu).
// ===========================================================================
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '../server/auth.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENV = path.join(ROOT, '.env')
const BACKUP = path.join(ROOT, '.env.bak-postfach')
const LOGIN_FILE = path.join(ROOT, 'data', 'DASHBOARD-LOGIN.txt')
const rotate = process.argv.includes('--rotate')

// Ohne verwechselbare Zeichen (0/O, 1/l/I), damit es sich am Handy abtippen lässt.
const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function randomPassword(len = 24) {
  let out = ''
  while (out.length < len) {
    const byte = crypto.randomBytes(1)[0]
    if (byte < Math.floor(256 / ALPHABET.length) * ALPHABET.length) out += ALPHABET[byte % ALPHABET.length]
  }
  return out
}

const text = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8') : ''
const has = (key) => new RegExp(`^${key}=.+`, 'm').test(text)
const keys = ['DASHBOARD_PASSWORD_HASH', 'DASHBOARD_SESSION_SECRET', 'DASHBOARD_RUNNER_TOKEN']

if (!rotate && keys.every(has)) {
  console.log('Login ist schon eingerichtet. Neues Passwort: --rotate')
  process.exit(0)
}

if (!fs.existsSync(BACKUP)) {
  fs.copyFileSync(ENV, BACKUP)
  fs.chmodSync(BACKUP, 0o600)
  console.log('Sicherung: .env.bak-postfach')
}

const password = randomPassword()
const values = {
  DASHBOARD_PASSWORD_HASH: hashPassword(password),
  DASHBOARD_SESSION_SECRET: crypto.randomBytes(32).toString('base64url'),
  DASHBOARD_RUNNER_TOKEN: crypto.randomBytes(32).toString('base64url')
}

// Vorhandene Zeilen ersetzen (nur bei --rotate), sonst am Ende anhängen.
let next = text
const appended = []
for (const key of keys) {
  const line = `${key}=${values[key]}`
  if (new RegExp(`^${key}=.*$`, 'm').test(next)) next = next.replace(new RegExp(`^${key}=.*$`, 'm'), line)
  else appended.push(line)
}
if (appended.length) {
  if (next && !next.endsWith('\n')) next += '\n'
  next += `\n# Login fürs Dashboard (scripts/dashboard-login.mjs) – Klartext in data/DASHBOARD-LOGIN.txt\n${appended.join('\n')}\n`
}
fs.writeFileSync(ENV, next, { mode: 0o600 })
fs.chmodSync(ENV, 0o600)

fs.mkdirSync(path.dirname(LOGIN_FILE), { recursive: true })
fs.writeFileSync(
  LOGIN_FILE,
  [
    'Dashboard-Login (Postfach: Mail öffnen, suchen, senden)',
    '',
    `Passwort: ${password}`,
    '',
    `Erstellt: ${new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}`,
    'Im Passwortmanager speichern und diese Datei danach gern löschen.',
    'Neues Passwort: node scripts/dashboard-login.mjs --rotate, dann docker compose up -d dashboard',
    ''
  ].join('\n'),
  { mode: 0o600 }
)
fs.chmodSync(LOGIN_FILE, 0o600)
console.log(`Login ${rotate ? 'erneuert' : 'eingerichtet'}. Passwort liegt in data/DASHBOARD-LOGIN.txt (chmod 600).`)
