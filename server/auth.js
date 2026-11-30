// ===========================================================================
// Login für geschützte Bereiche (zuerst: Postfach – Mail lesen, suchen, senden).
//
// Das Dashboard ist im Heim-WLAN und über Tailscale erreichbar, aber hatte
// keinen Login. Alles, was Mailtexte zeigt oder Mails verschickt, läuft deshalb
// nur noch mit Sitzung. Die Startseite und die übrigen Tabs bleiben offen.
//
//   .env  DASHBOARD_PASSWORD_HASH   scrypt-Hash (scripts/dashboard-login.mjs)
//         DASHBOARD_SESSION_SECRET  signiert das Sitzungs-Cookie
//         DASHBOARD_RUNNER_TOKEN    für den KI-Runner auf dem Host (Bearer)
//
// Sitzung: zustandsloses, signiertes Cookie (HttpOnly, SameSite=Strict, 30 Tage).
// Alle ändernden Anfragen mit Cookie brauchen zusätzlich eine passende
// Origin – sonst könnte eine andere Seite auf demselben Rechner (z. B. :8420)
// im Namen des Browsers Mails verschicken (SameSite ignoriert Ports).
// Fehlt die Konfiguration, ist alles Geschützte gesperrt (fail closed).
// ===========================================================================
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import express from 'express'

const scryptAsync = promisify(crypto.scrypt)

export const COOKIE = 'dash_session'
export const SESSION_MS = 30 * 24 * 3600 * 1000
const SCRYPT = { N: 16384, r: 8, p: 1 }
const KEYLEN = 32
const MAXMEM = 64 * 1024 * 1024

const env = (key) => (process.env[key] || '').trim()
export function authSettings() {
  return {
    passwordHash: env('DASHBOARD_PASSWORD_HASH'),
    secret: env('DASHBOARD_SESSION_SECRET'),
    runnerToken: env('DASHBOARD_RUNNER_TOKEN')
  }
}
export const loginConfigured = (s = authSettings()) => Boolean(s.passwordHash && s.secret.length >= 32)

// ---- Passwort ------------------------------------------------------------------
// Format: scrypt:N:r:p:salt:hash (base64url) – ohne „$“, weil docker compose
// in env_file-Werten sonst Variablen ersetzen würde.
export function hashPassword(password, salt = crypto.randomBytes(16)) {
  const key = crypto.scryptSync(String(password), salt, KEYLEN, { ...SCRYPT, maxmem: MAXMEM })
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join(':')
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, N, r, p, saltB, keyB] = parts
  const expected = Buffer.from(keyB, 'base64url')
  if (expected.length < 16) return false
  try {
    const actual = await scryptAsync(String(password ?? ''), Buffer.from(saltB, 'base64url'), expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p),
      maxmem: MAXMEM
    })
    return crypto.timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

// ---- Sitzung -------------------------------------------------------------------
const sign = (payload, secret) => crypto.createHmac('sha256', secret).update(payload).digest('base64url')

export function createSession(secret, now = Date.now()) {
  const payload = `v1.${now + SESSION_MS}`
  return `${payload}.${sign(payload, secret)}`
}

export function verifySession(token, secret, now = Date.now()) {
  if (!token || !secret) return false
  const m = /^(v1\.(\d{10,16}))\.([A-Za-z0-9_-]{43})$/.exec(String(token))
  if (!m) return false
  const expected = Buffer.from(sign(m[1], secret))
  const given = Buffer.from(m[3])
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false
  return Number(m[2]) > now
}

export function readCookie(req, name = COOKIE) {
  const header = req.headers?.cookie || ''
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

function cookieHeader(value, maxAgeSec, secure) {
  return [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`, secure ? 'Secure' : null]
    .filter(Boolean)
    .join('; ')
}

// ---- Herkunft (CSRF) -------------------------------------------------------------
/** Kommt die Anfrage von einer Seite dieses Dashboards (gleicher Host inkl. Port)? */
export function sameOrigin(req) {
  const host = req.get?.('host') || req.headers?.host
  let origin = req.get?.('origin') || req.headers?.origin
  if (!origin) {
    const referer = req.get?.('referer') || req.headers?.referer
    if (!referer) return false
    try {
      origin = new URL(referer).origin
    } catch {
      return false
    }
  }
  if (!host || origin === 'null') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

// ---- Fehlversuche ----------------------------------------------------------------
/** Max. 5 Fehlversuche je Adresse und 30 insgesamt pro 15 Minuten. */
export function createLimiter({ windowMs = 15 * 60 * 1000, perKey = 5, total = 30 } = {}) {
  const hits = new Map() // key -> [timestamps]
  let all = []
  const prune = (list, now) => list.filter((t) => now - t < windowMs)
  return {
    check(key, now = Date.now()) {
      all = prune(all, now)
      const mine = prune(hits.get(key) || [], now)
      hits.set(key, mine)
      const blocked = mine.length >= perKey ? mine : all.length >= total ? all : null
      if (!blocked) return { allowed: true, remaining: perKey - mine.length }
      return { allowed: false, retryAfterSec: Math.ceil((blocked[0] + windowMs - now) / 1000) }
    },
    fail(key, now = Date.now()) {
      hits.set(key, [...prune(hits.get(key) || [], now), now])
      all = [...prune(all, now), now]
    },
    reset(key) {
      hits.delete(key)
    }
  }
}

// ---- Middleware ------------------------------------------------------------------
export function hasSession(req, s = authSettings()) {
  return loginConfigured(s) && verifySession(readCookie(req), s.secret)
}

/** Nur mit gültiger Sitzung; ändernde Anfragen zusätzlich nur vom eigenen Dashboard. */
export function requireSession(req, res, next) {
  const s = authSettings()
  if (!loginConfigured(s)) return res.status(503).json({ error: 'Login ist noch nicht eingerichtet.', code: 'auth_unconfigured' })
  if (!verifySession(readCookie(req), s.secret)) return res.status(401).json({ error: 'Bitte anmelden.', code: 'auth_required' })
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
    return res.status(403).json({ error: 'Anfrage kam nicht vom Dashboard.', code: 'bad_origin' })
  }
  next()
}

/** Für den KI-Runner auf dem Host: Authorization: Bearer <DASHBOARD_RUNNER_TOKEN>. */
export function requireRunner(req, res, next) {
  const { runnerToken } = authSettings()
  if (runnerToken.length < 32) return res.status(503).json({ error: 'Runner-Token fehlt in der .env.' })
  const given = Buffer.from(String(req.get('authorization') || '').replace(/^Bearer\s+/i, ''))
  const expected = Buffer.from(runnerToken)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: 'Token ungültig.' })
  }
  next()
}

// ---- Routen: /api/auth -------------------------------------------------------------
export function authRouter({ limiter = createLimiter() } = {}) {
  const r = express.Router()

  r.get('/status', (req, res) => {
    const s = authSettings()
    res.json({ configured: loginConfigured(s), loggedIn: hasSession(req, s) })
  })

  r.post('/login', async (req, res) => {
    const s = authSettings()
    if (!loginConfigured(s)) return res.status(503).json({ error: 'Login ist noch nicht eingerichtet.', code: 'auth_unconfigured' })
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Anfrage kam nicht vom Dashboard.', code: 'bad_origin' })
    const key = req.ip || 'unbekannt'
    const gate = limiter.check(key)
    if (!gate.allowed) {
      res.set('Retry-After', String(gate.retryAfterSec))
      return res.status(429).json({ error: `Zu viele Fehlversuche. Versuch es in ${Math.ceil(gate.retryAfterSec / 60)} Minuten wieder.`, retryAfterSec: gate.retryAfterSec })
    }
    if (!(await verifyPassword(req.body?.password, s.passwordHash))) {
      limiter.fail(key)
      const left = limiter.check(key)
      return res.status(401).json({
        error: left.allowed
          ? `Falsches Passwort. Noch ${left.remaining} ${left.remaining === 1 ? 'Versuch' : 'Versuche'}, dann 15 Minuten Pause.`
          : 'Falsches Passwort. Jetzt 15 Minuten Pause.'
      })
    }
    limiter.reset(key)
    res.set('Set-Cookie', cookieHeader(createSession(s.secret), SESSION_MS / 1000, req.secure))
    res.json({ loggedIn: true })
  })

  r.post('/logout', (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Anfrage kam nicht vom Dashboard.', code: 'bad_origin' })
    res.set('Set-Cookie', cookieHeader('', 0, req.secure))
    res.json({ loggedIn: false })
  })

  return r
}
