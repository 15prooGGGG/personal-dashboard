// ===========================================================================
// SQLite-Speicher des Strom-Tabs (data/strom.sqlite, node:sqlite wie Sparplan).
//
//   minutes      ein Eintrag je Minute (40 Tage aufbewahrt) – für den 24-h-Verlauf
//   hours        Stundensummen (dauerhaft) – Tage, Monate, Kosten
//   group_hours  Stundensummen je Dienst/Container (dauerhaft)
//   meta         Einstellungen, Kalibrierung, gelernte Leerlaufleistung
//
// Zeitstempel sind Unix-Sekunden (UTC). Stundengrenzen in UTC fallen in Berlin
// immer auf volle Stunden, Tage/Monate werden beim Auswerten lokal gebildet.
// ===========================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../data')
export const DB_PATH = process.env.STROM_DB || path.join(DATA_DIR, 'strom.sqlite')

let db = null

export function openDb(file = DB_PATH) {
  if (db) return db
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
  db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS minutes (
      ts         INTEGER PRIMARY KEY,
      secs       REAL NOT NULL,
      wall_wh    REAL NOT NULL,
      pkg_wh     REAL NOT NULL,
      rest_wh    REAL NOT NULL,
      display_wh REAL NOT NULL,
      loss_wh    REAL NOT NULL,
      util       REAL,
      on_ac      INTEGER,
      src        TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hours (
      ts         INTEGER PRIMARY KEY,
      secs       REAL NOT NULL,
      wall_wh    REAL NOT NULL,
      pkg_wh     REAL NOT NULL,
      rest_wh    REAL NOT NULL,
      display_wh REAL NOT NULL,
      loss_wh    REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_hours (
      ts    INTEGER NOT NULL,
      grp   TEXT NOT NULL,
      label TEXT NOT NULL,
      wh    REAL NOT NULL,
      cpu_s REAL NOT NULL,
      PRIMARY KEY (ts, grp)
    );
    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
  return db
}

// Nur für Tests: frische In-Memory-Datenbank.
export function resetDbForTests() {
  db = null
  return openDb(':memory:')
}

// Schreibt eine Minute samt Stunden- und Dienstsummen in einer Transaktion.
// groups: Map key -> { label, wh, cpuS }
export function saveMinute(m, groups) {
  const d = openDb()
  const hour = Math.floor(m.ts / 3600) * 3600
  d.exec('BEGIN')
  try {
    d.prepare(
      `INSERT OR REPLACE INTO minutes (ts, secs, wall_wh, pkg_wh, rest_wh, display_wh, loss_wh, util, on_ac, src)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(m.ts, m.secs, m.wallWh, m.pkgWh, m.restWh, m.displayWh, m.lossWh, m.util, m.onAc == null ? null : m.onAc ? 1 : 0, m.src)
    d.prepare(
      `INSERT INTO hours (ts, secs, wall_wh, pkg_wh, rest_wh, display_wh, loss_wh) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET secs = secs + excluded.secs, wall_wh = wall_wh + excluded.wall_wh,
         pkg_wh = pkg_wh + excluded.pkg_wh, rest_wh = rest_wh + excluded.rest_wh,
         display_wh = display_wh + excluded.display_wh, loss_wh = loss_wh + excluded.loss_wh`
    ).run(hour, m.secs, m.wallWh, m.pkgWh, m.restWh, m.displayWh, m.lossWh)
    const g = d.prepare(
      `INSERT INTO group_hours (ts, grp, label, wh, cpu_s) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(ts, grp) DO UPDATE SET label = excluded.label, wh = wh + excluded.wh, cpu_s = cpu_s + excluded.cpu_s`
    )
    for (const [key, v] of groups) g.run(hour, key, v.label, v.wh, v.cpuS)
    d.exec('COMMIT')
  } catch (err) {
    d.exec('ROLLBACK')
    throw err
  }
}

export function pruneMinutes(beforeTs) {
  return openDb().prepare('DELETE FROM minutes WHERE ts < ?').run(beforeTs).changes
}

export function getMinutes(fromTs) {
  return openDb().prepare('SELECT * FROM minutes WHERE ts >= ? ORDER BY ts').all(fromTs)
}

export function firstMinuteTs() {
  return openDb().prepare('SELECT MIN(ts) AS ts FROM minutes').get()?.ts ?? null
}

export function getHours(fromTs = 0) {
  return openDb().prepare('SELECT * FROM hours WHERE ts >= ? ORDER BY ts').all(fromTs)
}

export function getGroupHours(fromTs = 0) {
  return openDb().prepare('SELECT ts, grp, label, wh, cpu_s FROM group_hours WHERE ts >= ? ORDER BY ts').all(fromTs)
}

export function getMeta(key) {
  const row = openDb().prepare('SELECT value FROM meta WHERE key = ?').get(key)
  return row ? JSON.parse(row.value) : null
}

export function setMeta(key, value) {
  openDb().prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
}
