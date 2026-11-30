import { useCallback, useEffect, useState } from 'react'
import PageSection from '../components/PageSection.tsx'
import LoginCard from '../components/LoginCard.tsx'
import MailBriefing from '../components/mail/MailBriefing.tsx'
import MailCompose from '../components/mail/MailCompose.tsx'
import { MailIcon } from '../components/icons.tsx'
import { useMediaQuery } from '../lib/useMediaQuery.ts'
import {
  addrLabel,
  api,
  formatBytes,
  fullDate,
  isAuthError,
  mailTime,
  type BriefingItem,
  type MailList,
  type MailMessage,
  type MailStatus,
  type MailSummary,
  type Outgoing
} from '../lib/mailApi.ts'

type View = 'important' | 'inbox' | 'sent'
const VIEWS: { id: View; label: string }[] = [
  { id: 'important', label: 'Wichtig' },
  { id: 'inbox', label: 'Posteingang' },
  { id: 'sent', label: 'Gesendet' }
]

const EMPTY: Outgoing = { to: '', cc: '', bcc: '', subject: '', text: '', attachments: [], replyTo: null }

/** Antwort vorbereiten: Empfänger, „Re:“, zitierter Text – optional mit Claudes Vorschlag. */
function replyDraft(m: MailMessage, ownAddress: string, suggestion = ''): Outgoing {
  const fromMe = ownAddress && m.from?.address?.toLowerCase() === ownAddress.toLowerCase()
  const to = fromMe ? (m.to.find(Boolean)?.address ?? '') : m.replyTo?.address || m.from?.address || m.senderAddress
  const subject = /^(re|aw)\s*:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`
  const quote = m.text
    .split('\n')
    .slice(0, 60)
    .map((l) => `> ${l}`)
    .join('\n')
  const head = `Am ${fullDate(m.date)} schrieb ${m.from?.name || m.from?.address || m.sender}:`
  return { ...EMPTY, to, subject, text: `${suggestion ? `${suggestion}\n` : ''}\n\n${head}\n${quote}`, replyTo: { folder: m.folder, uid: m.uid } }
}

export default function MailSection() {
  const [auth, setAuth] = useState<{ configured: boolean; loggedIn: boolean } | null>(null)

  const checkAuth = useCallback(() => {
    api<{ configured: boolean; loggedIn: boolean }>('/api/auth/status')
      .then(setAuth)
      .catch(() => setAuth({ configured: false, loggedIn: false }))
  }, [])
  useEffect(checkAuth, [checkAuth])
  const loggedOut = useCallback(() => setAuth((a) => (a ? { ...a, loggedIn: false } : a)), [])

  async function logout() {
    await api('/api/auth/logout', { method: 'POST', json: {} }).catch(() => {})
    loggedOut()
  }

  if (!auth) {
    return (
      <PageSection title="Postfach" icon={MailIcon} note="iCloud">
        <div className="state">Lädt …</div>
      </PageSection>
    )
  }
  if (!auth.configured) {
    return (
      <PageSection title="Postfach" icon={MailIcon} note="iCloud">
        <div className="state">Login ist noch nicht eingerichtet: auf dem Server node scripts/dashboard-login.mjs ausführen.</div>
      </PageSection>
    )
  }
  if (!auth.loggedIn) {
    return (
      <PageSection title="Postfach" icon={MailIcon} note="iCloud · geschützt">
        <LoginCard lead="Mails öffnen, suchen und senden ist geschützt. Die Startseite bleibt ohne Login sichtbar." onLoggedIn={checkAuth} />
      </PageSection>
    )
  }
  return <Mailbox onAuthError={loggedOut} onLogout={logout} />
}

function Mailbox({ onAuthError, onLogout }: { onAuthError: () => void; onLogout: () => void }) {
  const narrow = useMediaQuery('(max-width: 860px)')
  const [view, setView] = useState<View>('important')
  const [list, setList] = useState<{ data: MailList | null; loading: boolean; error: string | null }>({ data: null, loading: true, error: null })
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<{ q: string; data: MailList | null; loading: boolean; error: string | null } | null>(null)
  const [selected, setSelected] = useState<{ folder: string; uid: number } | null>(null)
  const [message, setMessage] = useState<{ data: MailMessage | null; loading: boolean; error: string | null }>({ data: null, loading: false, error: null })
  const [compose, setCompose] = useState<{ draft: Outgoing; ai: boolean; key: number } | null>(null)
  const [pendingReply, setPendingReply] = useState<{ uid: number; text: string } | null>(null)
  const [status, setStatus] = useState<MailStatus | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [importantCount, setImportantCount] = useState<number | null>(null)

  const handle = useCallback(
    (err: unknown, fallback: string) => {
      if (isAuthError(err)) onAuthError()
      return err instanceof Error ? err.message : fallback
    },
    [onAuthError]
  )

  const loadStatus = useCallback(() => {
    api<MailStatus>('/api/mail/status').then(setStatus).catch((e) => handle(e, ''))
  }, [handle])
  useEffect(loadStatus, [loadStatus])

  const loadList = useCallback(
    async (v: View, quiet = false) => {
      if (!quiet) setList((s) => ({ ...s, loading: true, error: null }))
      try {
        const data = await api<MailList>(`/api/mail/list?view=${v}`)
        setList({ data, loading: false, error: null })
        if (v === 'important') setImportantCount(data.mails.length)
      } catch (err) {
        setList({ data: null, loading: false, error: handle(err, 'Liste gerade nicht verfügbar.') })
      }
    },
    [handle]
  )

  useEffect(() => {
    loadList(view)
    const t = setInterval(() => loadList(view, true), 5 * 60 * 1000)
    return () => clearInterval(t)
  }, [view, loadList])

  // Ausgewählte Mail laden (als Klartext, nichts wird als gelesen markiert).
  useEffect(() => {
    if (!selected) return
    let cancelled = false
    setMessage({ data: null, loading: true, error: null })
    api<MailMessage>(`/api/mail/message?folder=${encodeURIComponent(selected.folder)}&uid=${selected.uid}`)
      .then((data) => !cancelled && setMessage({ data, loading: false, error: null }))
      .catch((err) => !cancelled && setMessage({ data: null, loading: false, error: handle(err, 'Mail konnte nicht geladen werden.') }))
    return () => {
      cancelled = true
    }
  }, [selected, handle])

  // Antwortvorschlag aus dem Briefing, sobald die Mail geladen ist.
  useEffect(() => {
    if (!pendingReply || !message.data || message.data.uid !== pendingReply.uid) return
    setCompose({ draft: replyDraft(message.data, status?.from ?? '', pendingReply.text), ai: true, key: Date.now() })
    setPendingReply(null)
  }, [pendingReply, message.data, status?.from])

  function open(m: { folder: string; uid: number }) {
    setCompose(null)
    setToast(null)
    setSelected({ folder: m.folder, uid: m.uid })
  }

  async function runSearch(e: React.FormEvent) {
    e.preventDefault()
    const q = query.trim()
    if (q.length < 2) return setSearch(null)
    const folder = list.data?.folder ?? 'INBOX'
    setSearch({ q, data: null, loading: true, error: null })
    try {
      const data = await api<MailList>(`/api/mail/search?q=${encodeURIComponent(q)}&folder=${encodeURIComponent(folder)}`)
      setSearch({ q, data, loading: false, error: null })
    } catch (err) {
      setSearch({ q, data: null, loading: false, error: handle(err, 'Suche fehlgeschlagen.') })
    }
  }

  function briefingOpen(it: BriefingItem) {
    open(it.mail)
  }
  function briefingReply(it: BriefingItem) {
    open(it.mail)
    setPendingReply({ uid: it.mail.uid, text: it.reply })
  }

  function sent(msg: string) {
    setCompose(null)
    setToast(msg)
    loadStatus()
    if (view === 'sent') loadList('sent')
  }

  const shown = search ? search : list
  const mails = shown.data?.mails ?? []
  const showReader = !narrow || Boolean(selected || compose)
  const showList = !narrow || !(selected || compose)

  return (
    <PageSection
      title="Postfach"
      icon={MailIcon}
      note={`iCloud${importantCount != null ? ` · ${importantCount} wichtig` : ''}`}
      action={
        <span className="pf-head-actions">
          <button type="button" className="btn btn--sm" onClick={() => (setSelected(null), setToast(null), setCompose({ draft: EMPTY, ai: false, key: Date.now() }))}>
            Neue Mail
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onLogout}>
            Abmelden
          </button>
        </span>
      }
    >
      <MailBriefing onAuthError={onAuthError} onOpen={briefingOpen} onReply={briefingReply} />

      <div className="pf-grid">
        {showList && (
          <div className="card pf-list">
            <div className="pf-list__tools">
              <div className="seg" role="tablist" aria-label="Ordner">
                {VIEWS.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    role="tab"
                    aria-selected={view === v.id}
                    className={view === v.id && !search ? 'is-active' : ''}
                    onClick={() => (setSearch(null), setQuery(''), setView(v.id))}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
              <form className="pf-search" onSubmit={runSearch} role="search">
                <input
                  id="mail-search"
                  className="pf-search__input"
                  placeholder="Absender, Betreff, Text"
                  aria-label="Mails durchsuchen"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  enterKeyHint="search"
                />
                {search ? (
                  <button type="button" className="pf-link" onClick={() => (setSearch(null), setQuery(''))}>
                    Zurück
                  </button>
                ) : (
                  <button type="submit" className="pf-link" disabled={query.trim().length < 2}>
                    Suchen
                  </button>
                )}
              </form>
            </div>
            {search && (
              <p className="pf-muted pf-list__hint">
                {search.loading ? `Suche nach „${search.q}“ … (kann bis zu einer Minute dauern)` : `${mails.length} Treffer für „${search.q}“ · letzte 90 Tage`}
              </p>
            )}
            {shown.loading && !search && <div className="state">Lädt …</div>}
            {shown.error && <div className="state">{shown.error}</div>}
            {!shown.loading && !shown.error && mails.length === 0 && !search && (
              <div className="state">{view === 'important' ? 'Nichts Wichtiges im Posteingang.' : 'Keine Mails.'}</div>
            )}
            <ul className="rows pf-rows">
              {mails.map((m) => (
                <MailRow key={`${m.folder}:${m.uid}`} m={m} open={selected?.uid === m.uid && selected.folder === m.folder} onOpen={() => open(m)} />
              ))}
            </ul>
          </div>
        )}

        {showReader && (
          <div className="card pf-reader">
            {narrow && (
              <button type="button" className="btn btn--ghost btn--sm pf-back" onClick={() => (setSelected(null), setCompose(null))}>
                ← Liste
              </button>
            )}
            {toast && (
              <p className="pf-ok" role="status">
                {toast}
              </p>
            )}
            {selected && <Reader state={message} onReply={(m) => setCompose({ draft: replyDraft(m, status?.from ?? ''), ai: false, key: Date.now() })} composing={Boolean(compose)} />}
            {!selected && !compose && !toast && (
              <div className="pf-empty">
                <p>Wähle links eine Mail – oder schreib eine neue.</p>
              </div>
            )}
            {compose && (
              <MailCompose
                key={compose.key}
                initial={compose.draft}
                aiHint={compose.ai}
                status={status}
                onClose={() => setCompose(null)}
                onSent={sent}
                onAuthError={onAuthError}
              />
            )}
          </div>
        )}
      </div>
    </PageSection>
  )
}

function MailRow({ m, open, onOpen }: { m: MailSummary; open: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className={`pf-mail${m.unread ? ' is-unread' : ''}${open ? ' is-open' : ''}`} onClick={onOpen} aria-current={open || undefined}>
        <span className="pf-mail__top">
          <span className="pf-mail__from">
            {m.topic && <span className="badge">{m.topic}</span>}
            <span className="pf-mail__name">{m.sender}</span>
          </span>
          <span className="pf-mail__time">
            {m.hasAttachments && <span aria-label="mit Anhang">📎 </span>}
            {mailTime(m.receivedAt)}
          </span>
        </span>
        <span className="pf-mail__subject">{m.subject}</span>
        {m.preview && <span className="pf-mail__preview">{m.preview}</span>}
      </button>
    </li>
  )
}

function Reader({
  state,
  onReply,
  composing
}: {
  state: { data: MailMessage | null; loading: boolean; error: string | null }
  onReply: (m: MailMessage) => void
  composing: boolean
}) {
  if (state.loading) return <div className="state">Lädt …</div>
  if (state.error) return <div className="state">{state.error}</div>
  const m = state.data
  if (!m) return null
  const to = m.to.filter(Boolean).map(addrLabel).join(', ')
  const cc = m.cc.filter(Boolean).map(addrLabel).join(', ')
  return (
    <article className="pf-msg">
      <header className="pf-msg__head">
        <div className="pf-msg__titles">
          <h3 className="pf-msg__subject">{m.subject}</h3>
          <div className="pf-msg__meta">
            <span className="pf-msg__from">{addrLabel(m.from) || m.sender}</span>
            <span>{fullDate(m.date)}</span>
            {m.topic && <span className="badge">{m.topic}</span>}
          </div>
          {to && <div className="pf-msg__meta pf-msg__to">An: {to}</div>}
          {cc && <div className="pf-msg__meta pf-msg__to">Cc: {cc}</div>}
        </div>
        {!composing && (
          <div className="pf-actions">
            <button type="button" className="btn btn--sm" onClick={() => onReply(m)}>
              Antworten
            </button>
          </div>
        )}
      </header>
      <div className="pf-msg__body">{m.text || '(kein lesbarer Text)'}</div>
      {m.attachments.length > 0 && (
        <div className="pf-msg__attach">
          {m.attachments.map((a) => (
            <span key={a.part}>
              📎 {a.filename} · {formatBytes(a.size)}
            </span>
          ))}
          <span className="pf-muted">Anhänge öffnest du in Apple Mail.</span>
        </div>
      )}
    </article>
  )
}
