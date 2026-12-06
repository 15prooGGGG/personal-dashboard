// Postfach-API (geschützt per Login, siehe server/mail/ und server/auth.js).

export interface MailSummary {
  uid: number
  folder: string
  sender: string
  senderAddress: string
  subject: string
  receivedAt: string
  unread: boolean
  flagged: boolean
  hasAttachments: boolean
  topic: string | null
  preview?: string
}

export interface MailAddress {
  name: string
  address: string
}

export interface MailMessage extends MailSummary {
  from: MailAddress | null
  replyTo: MailAddress | null
  to: (MailAddress | null)[]
  cc: (MailAddress | null)[]
  date: string
  messageId: string | null
  text: string
  attachments: { part: string; filename: string; type: string; size: number }[]
}

export interface MailList {
  view?: string
  folder: string
  query?: string
  mails: MailSummary[]
}

export interface MailStatus {
  configured: boolean
  from: string
  sentToday: number
  dailyLimit: number
  maxAttachmentBytes: number
}

export interface BriefingItem {
  title: string
  due: string
  reply: string
  mail: { uid: number; folder: string; sender: string; subject: string; receivedAt: string }
}

export interface BriefingState {
  briefing: { generatedAt: string; model: string | null; summary: string; items: BriefingItem[] } | null
  queued: boolean
  requestedAt: string | null
  runnerSeenAt: string | null
  lastError: { at: string; message: string } | null
}

export interface OutgoingAttachment {
  filename: string
  contentType: string
  data: string // base64
  size: number
}

export interface Outgoing {
  to: string
  cc: string
  bcc: string
  subject: string
  text: string
  attachments: OutgoingAttachment[]
  replyTo: { folder: string; uid: number } | null
}

/** Fehler mit HTTP-Status – 401 heißt: neu anmelden. */
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {}
  const res = await fetch(url, {
    ...rest,
    credentials: 'same-origin',
    headers: json !== undefined ? { 'Content-Type': 'application/json', ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body
  })
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    // keine JSON-Antwort
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error || 'Gerade nicht verfügbar.'
    throw new ApiError(msg, res.status)
  }
  return data as T
}

export const isAuthError = (err: unknown) => err instanceof ApiError && err.status === 401

/** Datei → base64 (ohne data:-Präfix). */
export function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'))
    r.readAsDataURL(file)
  })
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`
}

const TZ = 'Europe/Berlin'

/** Kurze Zeitangabe für Listen: heute Uhrzeit, diese Woche Wochentag, sonst Datum. */
export function mailTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const day = (x: Date) => x.toLocaleDateString('sv-SE', { timeZone: TZ })
  if (day(d) === day(now)) return d.toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
  const yesterday = new Date(now.getTime() - 86400000)
  if (day(d) === day(yesterday)) return 'gestern'
  if (now.getTime() - d.getTime() < 6 * 86400000) return d.toLocaleDateString('de-DE', { timeZone: TZ, weekday: 'short' })
  return d.toLocaleDateString('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: d.getFullYear() === now.getFullYear() ? undefined : '2-digit' })
}

export function fullDate(iso: string): string {
  return new Date(iso).toLocaleString('de-DE', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** YYYY-MM-DD → „Fr 05.12.“ */
export function dueLabel(due: string): string {
  if (!due) return 'offen'
  const d = new Date(`${due}T12:00:00`)
  return d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })
}

export const addrLabel = (a: MailAddress | null | undefined) => (a ? (a.name ? `${a.name} <${a.address}>` : a.address) : '')
