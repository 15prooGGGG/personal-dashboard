import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

const PASSWORD = 'richtig-langes-test-passwort'
process.env.DASHBOARD_SESSION_SECRET = crypto.randomBytes(32).toString('base64url')
process.env.DASHBOARD_RUNNER_TOKEN = crypto.randomBytes(32).toString('base64url')

const auth = await import('./auth.js')
const express = (await import('express')).default
process.env.DASHBOARD_PASSWORD_HASH = auth.hashPassword(PASSWORD)

test('Passwort: Hash ohne $ und richtige Prüfung', async () => {
  const hash = process.env.DASHBOARD_PASSWORD_HASH
  assert.ok(!hash.includes('$'), 'docker compose würde $ in env_file ersetzen')
  assert.equal(await auth.verifyPassword(PASSWORD, hash), true)
  assert.equal(await auth.verifyPassword('falsch', hash), false)
  assert.equal(await auth.verifyPassword(PASSWORD, 'kaputt'), false)
  assert.equal(await auth.verifyPassword(undefined, hash), false)
})

test('Sitzung: gültig, abgelaufen, manipuliert, falsches Secret', () => {
  const secret = 'x'.repeat(40)
  const now = Date.now()
  const token = auth.createSession(secret, now)
  assert.equal(auth.verifySession(token, secret, now + 1000), true)
  assert.equal(auth.verifySession(token, secret, now + auth.SESSION_MS + 1), false)
  assert.equal(auth.verifySession(token, 'y'.repeat(40), now), false)
  const [v, exp, sig] = token.split('.')
  assert.equal(auth.verifySession(`${v}.${Number(exp) + 999999}.${sig}`, secret, now), false)
  assert.equal(auth.verifySession('', secret, now), false)
})

const fakeReq = (headers, method = 'POST') => ({ method, headers, get: (k) => headers[k.toLowerCase()] })

test('Herkunft: gleicher Host inkl. Port, Referer als Ersatz', () => {
  assert.equal(auth.sameOrigin(fakeReq({ host: '192.168.178.54:3000', origin: 'http://192.168.178.54:3000' })), true)
  // Andere Seite auf demselben Rechner (SameSite ignoriert Ports!)
  assert.equal(auth.sameOrigin(fakeReq({ host: '192.168.178.54:3000', origin: 'http://192.168.178.54:8420' })), false)
  assert.equal(auth.sameOrigin(fakeReq({ host: 'a:3000', referer: 'http://a:3000/mail' })), true)
  assert.equal(auth.sameOrigin(fakeReq({ host: 'a:3000' })), false)
  assert.equal(auth.sameOrigin(fakeReq({ host: 'a:3000', origin: 'null' })), false)
})

test('Fehlversuche: 5 je Adresse, dann Pause; Reset nach Erfolg', () => {
  const lim = auth.createLimiter({ windowMs: 1000, perKey: 5, total: 100 })
  for (let i = 0; i < 5; i++) {
    assert.equal(lim.check('ip', 0).allowed, true)
    lim.fail('ip', 0)
  }
  const blocked = lim.check('ip', 10)
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.retryAfterSec >= 1)
  assert.equal(lim.check('andere', 10).allowed, true)
  assert.equal(lim.check('ip', 1001).allowed, true, 'nach Ablauf des Fensters wieder frei')
  lim.fail('x', 0)
  lim.reset('x')
  assert.equal(lim.check('x', 0).remaining, 5)
})

test('Fehlversuche: Obergrenze über alle Adressen', () => {
  const lim = auth.createLimiter({ windowMs: 1000, perKey: 5, total: 3 })
  lim.fail('a', 0)
  lim.fail('b', 0)
  lim.fail('c', 0)
  assert.equal(lim.check('d', 1).allowed, false)
})

function mockRes() {
  return {
    code: 200,
    body: null,
    status(c) {
      this.code = c
      return this
    },
    json(b) {
      this.body = b
      return this
    }
  }
}

test('requireSession: 401 ohne Cookie, 403 bei fremder Origin, sonst weiter', () => {
  const cookie = `${auth.COOKIE}=${auth.createSession(process.env.DASHBOARD_SESSION_SECRET)}`
  let res = mockRes()
  let passed = false
  auth.requireSession(fakeReq({ host: 'h:3000' }, 'GET'), res, () => (passed = true))
  assert.equal(res.code, 401)
  assert.equal(passed, false)

  res = mockRes()
  auth.requireSession(fakeReq({ host: 'h:3000', cookie, origin: 'http://h:8420' }, 'POST'), res, () => (passed = true))
  assert.equal(res.code, 403)
  assert.equal(passed, false)

  auth.requireSession(fakeReq({ host: 'h:3000', cookie }, 'GET'), mockRes(), () => (passed = true))
  assert.equal(passed, true)
  passed = false
  auth.requireSession(fakeReq({ host: 'h:3000', cookie, origin: 'http://h:3000' }, 'POST'), mockRes(), () => (passed = true))
  assert.equal(passed, true)
})

test('requireSession: ohne Konfiguration gesperrt (fail closed)', () => {
  const saved = process.env.DASHBOARD_PASSWORD_HASH
  process.env.DASHBOARD_PASSWORD_HASH = ''
  const res = mockRes()
  let passed = false
  auth.requireSession(fakeReq({ host: 'h' }, 'GET'), res, () => (passed = true))
  process.env.DASHBOARD_PASSWORD_HASH = saved
  assert.equal(res.code, 503)
  assert.equal(passed, false)
})

test('requireRunner: nur mit richtigem Bearer-Token', () => {
  let passed = false
  const res = mockRes()
  auth.requireRunner(fakeReq({ authorization: 'Bearer falsch' }, 'GET'), res, () => (passed = true))
  assert.equal(res.code, 401)
  auth.requireRunner(fakeReq({ authorization: `Bearer ${process.env.DASHBOARD_RUNNER_TOKEN}` }, 'GET'), mockRes(), () => (passed = true))
  assert.equal(passed, true)
})

test('Login-Route: Fehlversuche, Cookie-Attribute, Status, fremde Origin', async () => {
  const app = express()
  app.use(express.json())
  app.use('/api/auth', auth.authRouter())
  const server = app.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (path, body, headers = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...headers }, body: JSON.stringify(body) })
  try {
    let r = await post('/api/auth/login', { password: PASSWORD }, { origin: 'http://127.0.0.1:1' })
    assert.equal(r.status, 403)

    r = await post('/api/auth/login', { password: 'falsch' })
    assert.equal(r.status, 401)
    assert.match((await r.json()).error, /Noch 4 Versuche/)

    r = await post('/api/auth/login', { password: PASSWORD })
    assert.equal(r.status, 200)
    const setCookie = r.headers.get('set-cookie')
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Strict/)
    assert.match(setCookie, /Max-Age=2592000/)
    const cookie = setCookie.split(';')[0]

    r = await fetch(`${base}/api/auth/status`, { headers: { cookie } })
    assert.deepEqual(await r.json(), { configured: true, loggedIn: true })
    r = await fetch(`${base}/api/auth/status`)
    assert.deepEqual(await r.json(), { configured: true, loggedIn: false })

    for (let i = 0; i < 5; i++) await post('/api/auth/login', { password: 'falsch' })
    r = await post('/api/auth/login', { password: PASSWORD })
    assert.equal(r.status, 429, 'auch das richtige Passwort wartet die Pause ab')
    assert.ok(Number(r.headers.get('retry-after')) > 0)

    r = await post('/api/auth/logout', {}, { cookie })
    assert.match(r.headers.get('set-cookie'), /Max-Age=0/)
  } finally {
    server.close()
  }
})
