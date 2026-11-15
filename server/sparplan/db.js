// ===========================================================================
// SQLite-Speicher der Sparplan-Simulation (data/sparplan.sqlite).
// ---------------------------------------------------------------------------
// Nutzt das in Node 22 eingebaute node:sqlite – kein natives Zusatzpaket,
// läuft daher auf jedem x86-64-Linux (und im Alpine-Container) ohne Build.
//
// Tabellen:
//   prices  – Tagesschlusskurse je Ticker (einmal geholt, nie doppelt)
//   buys    – manuell erfasste Nachkäufe
//   meta    – letzter Abruf (Zeitpunkt, Erfolg, Fehlertext)
// ===========================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../data')
export const DB_PATH = process.env.SPARPLAN_DB || path.join(DATA_DIR, 'sparplan.sqlite')

let db = null

export function openDb(file = DB_PATH) {
  if (db) return db
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
  db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS prices (
      ticker TEXT NOT NULL,
      date   TEXT NOT NULL,
      close  REAL NOT NULL,
      PRIMARY KEY (ticker, date)
    );
    CREATE TABLE IF NOT EXISTS buys (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      date    TEXT NOT NULL,
      etf_id  TEXT NOT NULL,
      amount  REAL NOT NULL,
      note    TEXT NOT NULL DEFAULT '',
      created TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
  return db
}

export function savePrices(ticker, points) {
  const d = openDb()
  const stmt = d.prepare('INSERT OR REPLACE INTO prices (ticker, date, close) VALUES (?, ?, ?)')
  d.exec('BEGIN')
  try {
    for (const p of points) stmt.run(ticker, p.date, p.close)
    d.exec('COMMIT')
  } catch (err) {
    d.exec('ROLLBACK')
    throw err
  }
}

export function getPrices(ticker) {
  return openDb()
    .prepare('SELECT date, close FROM prices WHERE ticker = ? ORDER BY date')
    .all(ticker)
    .map((r) => ({ date: r.date, close: r.close }))
}

export function latestPriceDate(ticker) {
  return openDb().prepare('SELECT MAX(date) AS d FROM prices WHERE ticker = ?').get(ticker)?.d ?? null
}

export function getBuys() {
  return openDb()
    .prepare('SELECT id, date, etf_id AS etfId, amount, note FROM buys ORDER BY date, id')
    .all()
    .map((r) => ({ ...r }))
}

export function addBuy({ date, etfId, amount, note = '' }) {
  const r = openDb()
    .prepare('INSERT INTO buys (date, etf_id, amount, note) VALUES (?, ?, ?, ?)')
    .run(date, etfId, amount, note)
  return Number(r.lastInsertRowid)
}

export function deleteBuy(id) {
  return openDb().prepare('DELETE FROM buys WHERE id = ?').run(id).changes > 0
}

export function getMeta(key) {
  const row = openDb().prepare('SELECT value FROM meta WHERE key = ?').get(key)
  return row ? JSON.parse(row.value) : null
}

export function setMeta(key, value) {
  openDb().prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
}
