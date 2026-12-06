// ===========================================================================
// Mails senden und als Entwurf sichern (Vorbild: send_email im Mac-MCP).
//
//   - SMTP smtp.mail.me.com:587 (STARTTLS), gleiches App-Passwort wie IMAP.
//   - Kopie per IMAP APPEND in „Gesendet“ (iCloud macht das bei SMTP nicht).
//   - Antworten: In-Reply-To/References holt der Server selbst aus der
//     Originalmail – der Browser schickt nur Ordner + UID.
//   - Anhänge NUR als hochgeladene Bytes (base64). Dateipfade gibt es nicht:
//     sonst ließe sich z. B. die .env des Servers anhängen.
//   - Max. 20 Mails pro Tag; Protokoll in data/mail-sent.log (Zeit, Empfänger,
//     Betreff – nie der Text).
// Gesendet wird ausschließlich über POST /api/mail/send nach einem Klick im
// Dashboard. Die KI (Briefing) hat keinen Weg hierher.
// ===========================================================================
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import { config } from '../config.js'
import { MailError, appendMessage, clearListCache, replyContext } from './imap.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '../../data')
export const SENT_LOG = path.join(DATA_DIR, 'mail-sent.log')

export const DAILY_LIMIT = 20
export const MAX_RECIPIENTS = 20
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENTS = 10
const MAX_TEXT = 100000
const TZ = 'Europe/Berlin'

// ---- Absender ------------------------------------------------------------------
export function sender() {
  const user = (process.env.ICLOUD_MAIL_FROM || config.mail.username || '').trim()
  const address = user.includes('@') ? user : user ? `${user}@icloud.com` : ''
  const name = (process.env.ICLOUD_MAIL_FROM_NAME || '').trim()
  return { address, name }
}

// ---- Prüfen ----------------------------------------------------------------------
const EMAIL = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\]{2,}$/

export function parseAddresses(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,;\n]/)
  return list.map((a) => String(a ?? '').trim()).filter(Boolean)
}

function cleanFilename(name) {
  const base = String(name || 'Anhang').split(/[\\/]/).pop()
  const safe = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, '').trim().slice(0, 120)
  return safe || 'Anhang'
}

/**
 * Eingabe aus dem Browser prüfen. Liefert { message } oder wirft MailError(400).
 * Nur die hier ausdrücklich gebauten Felder gehen an nodemailer weiter.
 */
export function validateOutgoing(input = {}, { requireRecipient = true } = {}) {
  const to = parseAddresses(input.to)
  const cc = parseAddresses(input.cc)
  const bcc = parseAddresses(input.bcc)
  const all = [...to, ...cc, ...bcc]
  if (requireRecipient && !to.length) throw new MailError('Mindestens ein Empfänger (An) ist nötig.', 400)
  if (all.length > MAX_RECIPIENTS) throw new MailError(`Höchstens ${MAX_RECIPIENTS} Empfänger pro Mail.`, 400)
  const bad = all.filter((a) => !EMAIL.test(a))
  if (bad.length) throw new MailError(`Ungültige Adresse: ${bad.slice(0, 3).join(', ')}`, 400)

  const subject = String(input.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300)
  const text = String(input.text ?? '').replace(/\r\n?/g, '\n')
  if (text.length > MAX_TEXT) throw new MailError('Der Text ist zu lang.', 400)
  if (requireRecipient && !subject && !text.trim()) throw new MailError('Betreff oder Text fehlt.', 400)

  const raw = Array.isArray(input.attachments) ? input.attachments : []
  if (raw.length > MAX_ATTACHMENTS) throw new MailError(`Höchstens ${MAX_ATTACHMENTS} Anhänge.`, 400)
  let total = 0
  const attachments = raw.map((a) => {
    const data = String(a?.data ?? '')
    if (!/^[A-Za-z0-9+/=\s]*$/.test(data)) throw new MailError('Anhang ist beschädigt.', 400)
    const content = Buffer.from(data, 'base64')
    total += content.length
    const type = String(a?.contentType || '')
    // Ausdrücklich nur filename/contentType/content – kein path, href oder raw.
    return {
      filename: cleanFilename(a?.filename),
      contentType: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream',
      content
    }
  })
  if (total > MAX_ATTACHMENT_BYTES) throw new MailError('Anhänge sind zusammen größer als 10 MB.', 400)

  const replyTo = input.replyTo && input.replyTo.uid ? { folder: String(input.replyTo.folder || 'INBOX'), uid: Number(input.replyTo.uid) } : null
  return { to, cc, bcc, subject, text, attachments, replyTo }
}

// ---- Nachricht bauen ----------------------------------------------------------------
export async function buildRaw(message, { from, keepBcc = false, messageId, date = new Date(), inReplyTo, references } = {}) {
  const mail = {
    from: from.name ? { name: from.name, address: from.address } : from.address,
    to: message.to,
    cc: message.cc.length ? message.cc : undefined,
    bcc: message.bcc.length ? message.bcc : undefined,
    subject: message.subject,
    text: message.text,
    attachments: message.attachments,
    date,
    messageId,
    inReplyTo: inReplyTo || undefined,
    references: references?.length ? references : undefined,
    headers: { 'X-Mailer': 'Personal Dashboard' }
  }
  const node = new MailComposer(mail).compile()
  node.keepBcc = keepBcc
  return node.build()
}

const newMessageId = (from) => `<${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}@${from.address.split('@')[1] || 'dashboard.local'}>`

// ---- Tageslimit + Protokoll ---------------------------------------------------------
const dayOf = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ })

export function readLog(file = SENT_LOG) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

export function sentToday(now = new Date(), file = SENT_LOG) {
  const today = dayOf(now)
  return readLog(file).filter((e) => e.time && dayOf(e.time) === today).length
}

function writeLog(entry, file = SENT_LOG) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
}

// ---- Senden -------------------------------------------------------------------------
let transport = null
export function setTransport(t) {
  transport = t
}
function smtp() {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: 'smtp.mail.me.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: config.mail.username, pass: config.mail.password },
      connectionTimeout: 20000,
      greetingTimeout: 15000,
      socketTimeout: 60000
    })
  }
  return transport
}

/**
 * Mail senden. deps erlaubt Tests ohne Netz (append/reply/log-Datei).
 * Gibt { messageId, savedToSent, sentToday } zurück.
 */
export async function sendMail(input, deps = {}) {
  const { append = appendMessage, reply = replyContext, logFile = SENT_LOG, now = new Date() } = deps
  const message = validateOutgoing(input)
  const from = sender()
  if (!from.address) throw new MailError('Absenderadresse fehlt (ICLOUD_IMAP_USERNAME).', 503)
  const count = sentToday(now, logFile)
  if (count >= DAILY_LIMIT) throw new MailError(`Tageslimit erreicht (${DAILY_LIMIT} Mails). Morgen geht es wieder.`, 429)

  const headers = message.replyTo ? await reply(message.replyTo.folder, message.replyTo.uid) : {}
  const messageId = newMessageId(from)
  const opts = { from, messageId, date: now, inReplyTo: headers.inReplyTo, references: headers.references }
  const raw = await buildRaw(message, opts)
  const recipients = [...message.to, ...message.cc, ...message.bcc]

  try {
    await smtp().sendMail({ envelope: { from: from.address, to: recipients }, raw })
  } catch (err) {
    throw new MailError(`Senden fehlgeschlagen: ${err.response || err.message}`)
  }

  writeLog(
    {
      time: now.toISOString(),
      to: message.to,
      cc: message.cc,
      bccCount: message.bcc.length,
      subject: message.subject,
      attachments: message.attachments.length,
      messageId,
      reply: Boolean(message.replyTo)
    },
    logFile
  )
  clearListCache()

  let savedToSent = false
  try {
    await append('sent', await buildRaw(message, { ...opts, keepBcc: true }), ['\\Seen'])
    savedToSent = true
  } catch (err) {
    console.warn('mail sent copy:', err.message)
  }
  return { messageId, savedToSent, sentToday: count + 1, dailyLimit: DAILY_LIMIT }
}

/** Als Entwurf in den Entwürfe-Ordner legen (zählt nicht zum Tageslimit). */
export async function saveDraft(input, deps = {}) {
  const { append = appendMessage, reply = replyContext, now = new Date() } = deps
  const message = validateOutgoing(input, { requireRecipient: false })
  const from = sender()
  if (!from.address) throw new MailError('Absenderadresse fehlt (ICLOUD_IMAP_USERNAME).', 503)
  const headers = message.replyTo ? await reply(message.replyTo.folder, message.replyTo.uid) : {}
  const raw = await buildRaw(message, {
    from,
    keepBcc: true,
    messageId: newMessageId(from),
    date: now,
    inReplyTo: headers.inReplyTo,
    references: headers.references
  })
  await append('drafts', raw, ['\\Draft', '\\Seen'])
  return { saved: true }
}
