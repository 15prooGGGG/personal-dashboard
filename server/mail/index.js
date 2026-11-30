// ===========================================================================
// Postfach-API – eingehängt unter /api/mail (server/index.js), VOR dem
// globalen JSON-Parser, damit Anhänge bis 10 MB durchkommen.
//
// Offen (wie bisher, nur Absender/Betreff):  GET /api/mail  (in server/index.js)
// Mit Login:
//   GET  /api/mail/list?view=important|inbox|sent   Liste mit Vorschau
//   GET  /api/mail/message?folder=&uid=             eine Mail als Klartext
//   GET  /api/mail/search?q=&folder=                Absender/Betreff/Text, 90 Tage
//   GET  /api/mail/folders                          Ordner
//   GET  /api/mail/status                           Absender, Tageslimit
//   POST /api/mail/send                             senden (nach Bestätigung im UI)
//   POST /api/mail/draft                            als Entwurf sichern
//   GET  /api/mail/briefing                         letztes Briefing
//   POST /api/mail/briefing                         neues Briefing anfragen
// Mit Runner-Token (Host-Cron):
//   GET  /api/mail/briefing/job                     ist eine Runde fällig?
//   POST /api/mail/briefing/result                  Ergebnis von claude -p
//   POST /api/mail/briefing/error                   claude -p ist gescheitert
// ===========================================================================
import express from 'express'
import { requireSession, requireRunner } from '../auth.js'
import { isConfigured } from '../config.js'
import { MailError, getMessage, listFolders, listMessages, searchMessages } from './imap.js'
import { DAILY_LIMIT, MAX_ATTACHMENT_BYTES, saveDraft, sendMail, sender, sentToday } from './send.js'
import { currentBriefing, nextJob, requestRun, saveError, saveResult } from './briefing.js'

const fail = (res, err, label) => {
  const status = err instanceof MailError ? err.status : 500
  if (status >= 500) console.error(`mail ${label}:`, err.message)
  res.status(status).json({ error: err instanceof MailError ? err.message : 'Gerade nicht verfügbar.' })
}

export function mailRouter() {
  const r = express.Router()
  const small = express.json()
  const large = express.json({ limit: '15mb' })

  r.get('/status', requireSession, (req, res) => {
    res.json({ configured: isConfigured.mail, from: sender().address, sentToday: sentToday(), dailyLimit: DAILY_LIMIT, maxAttachmentBytes: MAX_ATTACHMENT_BYTES })
  })

  r.get('/list', requireSession, async (req, res) => {
    const view = ['important', 'inbox', 'sent'].includes(req.query.view) ? req.query.view : 'important'
    try {
      res.json(await listMessages(view))
    } catch (err) {
      fail(res, err, 'list')
    }
  })

  r.get('/message', requireSession, async (req, res) => {
    try {
      res.json(await getMessage(req.query.folder, req.query.uid))
    } catch (err) {
      fail(res, err, 'message')
    }
  })

  r.get('/search', requireSession, async (req, res) => {
    try {
      res.json(await searchMessages({ q: req.query.q, folder: req.query.folder || 'INBOX' }))
    } catch (err) {
      fail(res, err, 'search')
    }
  })

  r.get('/folders', requireSession, async (req, res) => {
    try {
      res.json({ folders: await listFolders() })
    } catch (err) {
      fail(res, err, 'folders')
    }
  })

  r.post('/send', requireSession, large, async (req, res) => {
    try {
      res.json(await sendMail(req.body || {}))
    } catch (err) {
      fail(res, err, 'send')
    }
  })

  r.post('/draft', requireSession, large, async (req, res) => {
    try {
      res.json(await saveDraft(req.body || {}))
    } catch (err) {
      fail(res, err, 'draft')
    }
  })

  // ---- Briefing ----------------------------------------------------------------
  r.get('/briefing', requireSession, (req, res) => res.json(currentBriefing()))

  r.post('/briefing', requireSession, small, (req, res) => {
    requestRun()
    res.json(currentBriefing())
  })

  r.get('/briefing/job', requireRunner, async (req, res) => {
    try {
      res.json(await nextJob(async () => (await listMessages('important')).mails))
    } catch (err) {
      fail(res, err, 'briefing job')
    }
  })

  r.post('/briefing/result', requireRunner, express.json({ limit: '1mb' }), (req, res) => {
    try {
      res.json(saveResult(req.body))
    } catch (err) {
      console.error('mail briefing result:', err.message)
      res.status(400).json({ error: err.message })
    }
  })

  r.post('/briefing/error', requireRunner, small, (req, res) => {
    saveError(req.body?.message)
    res.json({ ok: true })
  })

  // Zu große Uploads verständlich melden statt als HTML-Fehlerseite.
  r.use((err, req, res, next) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Anhänge sind zu groß (max. 10 MB).' })
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültige Anfrage.' })
    next(err)
  })

  return r
}
