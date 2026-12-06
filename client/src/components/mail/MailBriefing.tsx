import { useCallback, useEffect, useState } from 'react'
import { api, dueLabel, fullDate, isAuthError, type BriefingItem, type BriefingState } from '../../lib/mailApi.ts'

// „Was muss ich tun?“ – Claude (über das Abo, per Runner auf dem Host) liest
// Absender, Betreff und Vorschau der wichtigen Mails und schlägt Aufgaben und
// Antworttexte vor. Senden kann Claude nicht; Antworten landen nur im Formular.
export default function MailBriefing({
  onAuthError,
  onOpen,
  onReply
}: {
  onAuthError: () => void
  onOpen: (item: BriefingItem) => void
  onReply: (item: BriefingItem) => void
}) {
  const [state, setState] = useState<BriefingState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setState(await api<BriefingState>('/api/mail/briefing'))
      setError(null)
    } catch (err) {
      if (isAuthError(err)) onAuthError()
      else setError('Briefing gerade nicht verfügbar.')
    }
  }, [onAuthError])

  useEffect(() => {
    load()
  }, [load])

  // Solange eine Runde angefragt ist: alle 20 s nachsehen.
  useEffect(() => {
    if (!state?.queued) return
    const t = setInterval(load, 20000)
    return () => clearInterval(t)
  }, [state?.queued, load])

  async function request() {
    setBusy(true)
    try {
      setState(await api<BriefingState>('/api/mail/briefing', { method: 'POST', json: {} }))
    } catch (err) {
      if (isAuthError(err)) onAuthError()
      else setError(err instanceof Error ? err.message : 'Konnte nicht anfragen.')
    } finally {
      setBusy(false)
    }
  }

  const keyOf = (it: BriefingItem) => `${it.mail.folder}:${it.mail.uid}:${it.title}`

  async function addTodo(it: BriefingItem) {
    const text = it.due ? `${it.title} (bis ${dueLabel(it.due)})` : it.title
    try {
      await api('/api/todos', { method: 'POST', json: { text } })
      setAdded((s) => new Set(s).add(keyOf(it)))
    } catch {
      setError('To-do konnte nicht gespeichert werden.')
    }
  }

  const b = state?.briefing
  const runnerStale = state?.queued && (!state.runnerSeenAt || Date.now() - new Date(state.runnerSeenAt).getTime() > 10 * 60000)

  return (
    <div className="card pf-brief">
      <div className="pf-brief__main">
        <div className="pf-eyebrow">Briefing{b ? ` · ${fullDate(b.generatedAt)}` : ''}</div>
        <h3 className="pf-brief__title">Was du tun musst</h3>
        {error && <p className="pf-error">{error}</p>}
        {state?.lastError && (
          <p className="pf-brief__err" role="alert">
            {/auth|login|sign in|anmeld/i.test(state.lastError.message) ? (
              <>
                Claude ist auf dem Server abgemeldet – dort einmal <code>claude auth login</code> ausführen, dann klappt es automatisch.
              </>
            ) : (
              <>Claude konnte nicht antworten: {state.lastError.message}</>
            )}
          </p>
        )}
        {!state && !error && <p className="pf-muted">Lädt …</p>}
        {state && !b && !state.queued && <p className="pf-muted">Noch kein Briefing. Es entsteht täglich ab 6:30 – oder jetzt per Knopf.</p>}
        {b && b.summary && <p className="pf-brief__summary">{b.summary}</p>}
        {b && b.items.length > 0 && (
          <ul className="pf-brief__list">
            {b.items.map((it) => {
              const done = added.has(keyOf(it))
              return (
                <li className="pf-brief__item" key={keyOf(it)}>
                  <span className={`pf-brief__due${it.due ? '' : ' is-open'}`}>{dueLabel(it.due)}</span>
                  <span className="pf-brief__text">
                    {it.title}
                    <button type="button" className="pf-brief__src" onClick={() => onOpen(it)}>
                      aus „{it.mail.subject}“ · {it.mail.sender}
                    </button>
                  </span>
                  <span className="pf-brief__actions">
                    {it.reply && (
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => onReply(it)}>
                        Antwort
                      </button>
                    )}
                    <button type="button" className={`btn btn--sm${done ? ' is-added' : ' btn--ghost'}`} onClick={() => addTodo(it)} disabled={done}>
                      {done ? '✓ To-do' : 'Als To-do'}
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className="pf-brief__side">
        <button type="button" className="btn btn--sm" onClick={request} disabled={busy || state?.queued}>
          {state?.queued ? 'Wird erstellt …' : 'Neu erstellen'}
        </button>
        <span className="pf-muted">
          {state?.queued ? (state.lastError ? 'neuer Versuch alle 30 Minuten' : runnerStale ? 'Runner meldet sich gerade nicht' : 'dauert ein paar Minuten') : 'über dein Claude-Abo'}
        </span>
      </div>
    </div>
  )
}
