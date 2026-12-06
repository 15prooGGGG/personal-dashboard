// ===========================================================================
// iCloud Mail per IMAP – nur lesend (Ordner werden mit EXAMINE geöffnet,
// Inhalte mit BODY.PEEK geholt: nichts wird als gelesen markiert).
// Vorbild: get_important_emails / search_emails / list_mailboxes aus dem
// Mac-MCP „iCloud Briefing“.
// ===========================================================================
import { ImapFlow } from 'imapflow'
import { config, isConfigured } from '../config.js'
import { matchTopic, INCLUDE_FLAGGED, SCAN_RECENT } from '../mail-filters.js'
import { cleanText, htmlToText, previewOf } from './text.js'

export const IMAP_HOST = 'imap.mail.me.com'

export class MailError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

function newClient() {
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: 993,
    secure: true,
    auth: { user: config.mail.username, pass: config.mail.password },
    logger: false,
    // iCloud ist manchmal träge – lieber früh abbrechen als die Seite hängen lassen.
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 60000
  })
  // Ohne Listener würde ein Socket-Fehler den ganzen Server beenden.
  client.on('error', (err) => console.warn('imap:', err.message))
  return client
}

/** Verbindung öffnen, optional Ordner nur lesend sperren, fn ausführen, abmelden. */
export async function withMailbox(folder, fn, { readOnly = true } = {}) {
  if (!isConfigured.mail) throw new MailError('iCloud Mail ist nicht eingerichtet.', 503)
  const client = newClient()
  try {
    await client.connect()
  } catch (err) {
    throw new MailError(`iCloud nicht erreichbar: ${err.responseText || err.message}`)
  }
  try {
    if (folder == null) return await fn(client)
    let lock
    try {
      lock = await client.getMailboxLock(folder, { readOnly })
    } catch {
      throw new MailError(`Ordner „${folder}“ nicht gefunden.`, 404)
    }
    try {
      return await fn(client)
    } finally {
      lock.release()
    }
  } finally {
    await client.logout().catch(() => client.close())
  }
}

// ---- Ordner ----------------------------------------------------------------------
let folderCache = null
const FOLDER_TTL = 10 * 60 * 1000

export async function listFolders({ fresh = false } = {}) {
  if (!fresh && folderCache && Date.now() - folderCache.ts < FOLDER_TTL) return folderCache.value
  const value = await withMailbox(null, async (client) => {
    const boxes = await client.list()
    return boxes
      .filter((b) => !b.flags?.has?.('\\Noselect'))
      .map((b) => ({ path: b.path, name: b.name, specialUse: b.specialUse || null }))
  })
  folderCache = { ts: Date.now(), value }
  return value
}

const FALLBACK = { inbox: 'INBOX', sent: 'Sent Messages', drafts: 'Drafts', archive: 'Archive' }
const SPECIAL = { inbox: '\\Inbox', sent: '\\Sent', drafts: '\\Drafts', archive: '\\Archive' }

/**
 * Pfad eines Spezialordners (Gesendet, Entwürfe …). iCloud-Standardnamen
 * zuerst: In diesem Postfach meldet der Server einen Altordner „Sent Items“
 * (zuletzt 2021) als \Sent, Apple Mail nutzt aber „Sent Messages“.
 */
export async function folderFor(kind) {
  if (kind === 'inbox') return 'INBOX'
  const folders = await listFolders()
  return folders.find((f) => f.path === FALLBACK[kind])?.path || folders.find((f) => f.specialUse === SPECIAL[kind])?.path || FALLBACK[kind]
}

/** Nur Ordner zulassen, die es im Postfach wirklich gibt. */
export async function checkFolder(path) {
  const p = String(path || 'INBOX')
  if (p === 'INBOX') return p
  const folders = await listFolders()
  if (!folders.some((f) => f.path === p)) throw new MailError('Unbekannter Ordner.', 400)
  return p
}

// ---- Struktur einer Nachricht ----------------------------------------------------
function leaves(node, out = []) {
  if (!node) return out
  if (node.childNodes?.length) node.childNodes.forEach((c) => leaves(c, out))
  else out.push(node)
  return out
}
const partId = (node) => node.part || '1'
const fileName = (node) => node.dispositionParameters?.filename || node.parameters?.name || null

/** Bester Textteil: text/plain bevorzugt, sonst text/html (keine Anhänge). */
export function findTextPart(structure) {
  const candidates = leaves(structure).filter((n) => /^text\/(plain|html)$/i.test(n.type || '') && n.disposition !== 'attachment')
  const plain = candidates.find((n) => /plain/i.test(n.type))
  const pick = plain || candidates.find((n) => /html/i.test(n.type))
  return pick ? { part: partId(pick), html: /html/i.test(pick.type), size: pick.size || 0 } : null
}

export function listAttachments(structure) {
  return leaves(structure)
    .filter((n) => n.disposition === 'attachment' || (fileName(n) && n.disposition !== 'inline'))
    .map((n) => ({ part: partId(n), filename: fileName(n) || 'Anhang', type: n.type || 'application/octet-stream', size: n.size || 0 }))
}

const addr = (a) => (a ? { name: a.name || '', address: a.address || '' } : null)

export function summarize(msg, folder) {
  const from = msg.envelope?.from?.[0]
  const subject = msg.envelope?.subject || ''
  const flagged = Boolean(msg.flags?.has?.('\\Flagged'))
  return {
    uid: msg.uid,
    folder,
    sender: from?.name || from?.address || 'Unbekannt',
    senderAddress: from?.address || '',
    to: (msg.envelope?.to || []).map(addr),
    subject: subject || '(kein Betreff)',
    receivedAt: (msg.internalDate || msg.envelope?.date || new Date()).toISOString(),
    unread: !msg.flags?.has?.('\\Seen'),
    flagged,
    hasAttachments: listAttachments(msg.bodyStructure).length > 0,
    topic: matchTopic(subject, from?.address, from?.name) || (flagged ? 'Geflaggt' : null)
  }
}

async function readStream(stream) {
  if (!stream) return ''
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function downloadText(client, uid, textPart, maxBytes) {
  if (!textPart) return ''
  const { content } = await client.download(String(uid), textPart.part, { uid: true, maxBytes })
  const raw = await readStream(content)
  return textPart.html ? htmlToText(raw) : cleanText(raw)
}

// ---- Vorschauen (gecacht) ----------------------------------------------------------
const previewCache = new Map()
const PREVIEW_MAX = 800

async function previewFor(client, folder, msg) {
  const key = `${folder}|${client.mailbox?.uidValidity}|${msg.uid}`
  if (previewCache.has(key)) return previewCache.get(key)
  let preview = ''
  try {
    const textPart = findTextPart(msg.bodyStructure)
    preview = previewOf(await downloadText(client, msg.uid, textPart, textPart?.html ? 60000 : 4000))
  } catch (err) {
    console.warn('mail preview:', err.message)
  }
  previewCache.set(key, preview)
  if (previewCache.size > PREVIEW_MAX) previewCache.delete(previewCache.keys().next().value)
  return preview
}

const FETCH_QUERY = { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true }

async function fetchMessages(client, range, opts) {
  const out = []
  for await (const msg of client.fetch(range, FETCH_QUERY, opts)) out.push(msg)
  return out
}

// imapflow arbeitet Befehle pro Verbindung seriell ab (~0,6 s je Vorschau bei
// iCloud). Fehlende Vorschauen deshalb über bis zu 4 Verbindungen parallel
// laden; danach kommen sie aus dem Cache.
const PREVIEW_CONNECTIONS = 4

async function withPreviews(folder, uidValidity, msgs) {
  const key = (m) => `${folder}|${uidValidity}|${m.uid}`
  const missing = msgs.filter((m) => !previewCache.has(key(m)))
  if (missing.length) {
    const n = Math.min(PREVIEW_CONNECTIONS, Math.ceil(missing.length / 4))
    const chunks = Array.from({ length: n }, (_, i) => missing.filter((_, j) => j % n === i))
    await Promise.all(
      chunks.map((chunk) =>
        withMailbox(folder, async (client) => {
          for (const m of chunk) await previewFor(client, folder, m)
        }).catch((err) => console.warn('mail preview:', err.message))
      )
    )
  }
  return msgs.map((m) => ({ ...summarize(m, folder), preview: previewCache.get(key(m)) ?? '' }))
}

const newestFirst = (a, b) => new Date(b.internalDate || 0) - new Date(a.internalDate || 0)

// ---- Listen: wichtig / Posteingang / Gesendet --------------------------------------
const listCache = new Map()
const LIST_TTL = 60 * 1000
export const clearListCache = () => listCache.clear()

export async function listMessages(view = 'important', { limit = 30 } = {}) {
  const cached = listCache.get(view)
  if (cached && Date.now() - cached.ts < LIST_TTL) return cached.value
  const folder = view === 'sent' ? await folderFor('sent') : 'INBOX'
  const scan = view === 'important' ? SCAN_RECENT : limit
  const { msgs, uidValidity } = await withMailbox(folder, async (client) => {
    const total = client.mailbox.exists || 0
    if (!total) return { msgs: [], uidValidity: null }
    let found = await fetchMessages(client, `${Math.max(1, total - scan + 1)}:*`, { uid: false })
    if (view === 'important') {
      found = found.filter((m) => {
        const s = summarize(m, folder)
        return (s.topic && s.topic !== 'Geflaggt') || (INCLUDE_FLAGGED && s.flagged)
      })
    }
    return { msgs: found.sort(newestFirst).slice(0, limit), uidValidity: client.mailbox.uidValidity }
  })
  const value = { view, folder, mails: await withPreviews(folder, uidValidity, msgs) }
  listCache.set(view, { ts: Date.now(), value })
  return value
}

// ---- Suche (wie search_emails: Absender, Betreff oder Text) -----------------------
export async function searchMessages({ q, folder = 'INBOX', days = 90, limit = 30 }) {
  const term = String(q || '').trim()
  if (term.length < 2) throw new MailError('Mindestens 2 Zeichen eingeben.', 400)
  if (term.length > 100) throw new MailError('Suchbegriff ist zu lang.', 400)
  const path = await checkFolder(folder)
  const since = new Date(Date.now() - Math.min(Math.max(Number(days) || 90, 1), 365) * 86400000)
  const { msgs, uidValidity } = await withMailbox(path, async (client) => {
    const uids = (await client.search({ since, or: [{ from: term }, { subject: term }, { body: term }] }, { uid: true })) || []
    if (!uids.length) return { msgs: [], uidValidity: null }
    const pick = uids.sort((a, b) => a - b).slice(-limit)
    return { msgs: (await fetchMessages(client, pick.join(','), { uid: true })).sort(newestFirst), uidValidity: client.mailbox.uidValidity }
  })
  return { folder: path, query: term, mails: await withPreviews(path, uidValidity, msgs) }
}

// ---- Einzelne Mail ----------------------------------------------------------------
function parseReferences(headerBuf) {
  const text = headerBuf ? headerBuf.toString('utf8').replace(/\r?\n[ \t]+/g, ' ') : ''
  const m = /^references:\s*(.+)$/im.exec(text)
  return m ? (m[1].match(/<[^<>\s]+>/g) || []) : []
}

export async function getMessage(folder, uid) {
  const id = Number(uid)
  if (!Number.isInteger(id) || id < 1) throw new MailError('Ungültige Mail.', 400)
  const path = await checkFolder(folder)
  return withMailbox(path, async (client) => {
    const msg = await client.fetchOne(String(id), { ...FETCH_QUERY, headers: ['references', 'reply-to'] }, { uid: true })
    if (!msg) throw new MailError('Mail nicht gefunden.', 404)
    const textPart = findTextPart(msg.bodyStructure)
    let text = await downloadText(client, id, textPart, textPart?.html ? 800000 : 400000)
    if (text.length > 100000) text = `${text.slice(0, 100000)}\n\n[… gekürzt]`
    const env = msg.envelope || {}
    return {
      ...summarize(msg, path),
      from: addr(env.from?.[0]),
      replyTo: addr(env.replyTo?.[0]) || addr(env.from?.[0]),
      cc: (env.cc || []).map(addr),
      date: (env.date || msg.internalDate || new Date()).toISOString(),
      messageId: env.messageId || null,
      references: parseReferences(msg.headers),
      text,
      attachments: listAttachments(msg.bodyStructure)
    }
  })
}

/** Zieladresse und Kopfzeilen für eine Antwort (vom Server ermittelt, nicht vom Browser). */
export async function replyContext(folder, uid) {
  const m = await getMessage(folder, uid)
  return {
    inReplyTo: m.messageId,
    references: [...m.references, m.messageId].filter(Boolean).slice(-20),
    subject: m.subject,
    replyTo: m.replyTo
  }
}

// ---- Schreiben in Ordner (Gesendet-Kopie, Entwürfe) -------------------------------
export async function appendMessage(kind, raw, flags) {
  const path = await folderFor(kind)
  return withMailbox(null, (client) => client.append(path, raw, flags, new Date()))
}
