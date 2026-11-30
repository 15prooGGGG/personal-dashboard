import { useRef, useState } from 'react'
import { api, formatBytes, isAuthError, readAsBase64, type MailStatus, type Outgoing } from '../../lib/mailApi.ts'

const EMAIL = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\]{2,}$/
const split = (v: string) =>
  v
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)

type Stage = 'edit' | 'confirm' | 'sending'

// Neue Mail oder Antwort. Senden nur über den Bestätigungsschritt.
export default function MailCompose({
  initial,
  aiHint,
  status,
  onClose,
  onSent,
  onAuthError
}: {
  initial: Outgoing
  aiHint: boolean
  status: MailStatus | null
  onClose: () => void
  onSent: (message: string) => void
  onAuthError: () => void
}) {
  const [draft, setDraft] = useState<Outgoing>(initial)
  const [showCc, setShowCc] = useState(Boolean(initial.cc || initial.bcc))
  const [stage, setStage] = useState<Stage>('edit')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const set = (patch: Partial<Outgoing>) => setDraft((d) => ({ ...d, ...patch }))
  const maxBytes = status?.maxAttachmentBytes ?? 10 * 1024 * 1024
  const totalBytes = draft.attachments.reduce((s, a) => s + a.size, 0)
  const limitReached = status ? status.sentToday >= status.dailyLimit : false

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setError(null)
    const next = [...draft.attachments]
    let total = totalBytes
    for (const f of Array.from(files)) {
      if (total + f.size > maxBytes) {
        setError(`„${f.name}“ passt nicht mehr – zusammen max. ${formatBytes(maxBytes)}.`)
        break
      }
      next.push({ filename: f.name, contentType: f.type || 'application/octet-stream', size: f.size, data: await readAsBase64(f) })
      total += f.size
    }
    set({ attachments: next })
    if (fileRef.current) fileRef.current.value = ''
  }

  function check(): string | null {
    const all = [...split(draft.to), ...split(draft.cc), ...split(draft.bcc)]
    if (!split(draft.to).length) return 'Trag mindestens einen Empfänger bei „An“ ein.'
    const bad = all.filter((a) => !EMAIL.test(a))
    if (bad.length) return `Diese Adresse stimmt nicht: ${bad[0]}`
    if (all.length > 20) return 'Höchstens 20 Empfänger pro Mail.'
    if (!draft.subject.trim() && !draft.text.trim()) return 'Betreff oder Text fehlt.'
    return null
  }

  function askConfirm() {
    const problem = check()
    if (problem) return setError(problem)
    setError(null)
    setStage('confirm')
  }

  async function send() {
    setStage('sending')
    setError(null)
    try {
      const r = await api<{ savedToSent: boolean; sentToday: number; dailyLimit: number }>('/api/mail/send', { method: 'POST', json: draft })
      onSent(r.savedToSent ? 'Gesendet · Kopie liegt in „Gesendet“' : 'Gesendet · Kopie in „Gesendet“ hat nicht geklappt')
    } catch (err) {
      if (isAuthError(err)) return onAuthError()
      setError(err instanceof Error ? err.message : 'Senden fehlgeschlagen.')
      setStage('edit')
    }
  }

  async function saveDraft() {
    setError(null)
    setNote(null)
    try {
      await api('/api/mail/draft', { method: 'POST', json: draft })
      setNote('Als Entwurf gesichert – du findest ihn in Apple Mail unter „Entwürfe“.')
    } catch (err) {
      if (isAuthError(err)) return onAuthError()
      setError(err instanceof Error ? err.message : 'Entwurf konnte nicht gesichert werden.')
    }
  }

  const locked = stage !== 'edit'

  return (
    <form className="pf-compose" onSubmit={(e) => (e.preventDefault(), askConfirm())}>
      <div className="pf-compose__head">
        <h4 className="pf-compose__title">{draft.replyTo ? 'Antworten' : 'Neue Mail'}</h4>
        <button type="button" className="pf-link" onClick={onClose}>
          Verwerfen
        </button>
      </div>
      <label className="pf-field" htmlFor="c-to">
        <span>An</span>
        <input id="c-to" className="pf-input" value={draft.to} onChange={(e) => set({ to: e.target.value })} disabled={locked} autoComplete="email" inputMode="email" />
      </label>
      {showCc ? (
        <>
          <label className="pf-field" htmlFor="c-cc">
            <span>Cc</span>
            <input id="c-cc" className="pf-input" value={draft.cc} onChange={(e) => set({ cc: e.target.value })} disabled={locked} inputMode="email" />
          </label>
          <label className="pf-field" htmlFor="c-bcc">
            <span>Bcc</span>
            <input id="c-bcc" className="pf-input" value={draft.bcc} onChange={(e) => set({ bcc: e.target.value })} disabled={locked} inputMode="email" />
          </label>
        </>
      ) : (
        <button type="button" className="pf-link pf-link--field" onClick={() => setShowCc(true)}>
          + Cc / Bcc
        </button>
      )}
      <label className="pf-field" htmlFor="c-subj">
        <span>Betreff</span>
        <input id="c-subj" className="pf-input" value={draft.subject} onChange={(e) => set({ subject: e.target.value })} disabled={locked} />
      </label>
      <textarea id="c-body" className="pf-input pf-compose__text" aria-label="Nachricht" value={draft.text} onChange={(e) => set({ text: e.target.value })} disabled={locked} />

      {draft.attachments.length > 0 && (
        <ul className="pf-attach">
          {draft.attachments.map((a, i) => (
            <li key={`${a.filename}-${i}`}>
              <span>
                {a.filename} · {formatBytes(a.size)}
              </span>
              {!locked && (
                <button type="button" className="pf-attach__x" aria-label={`${a.filename} entfernen`} onClick={() => set({ attachments: draft.attachments.filter((_, j) => j !== i) })}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p className="pf-error" role="alert">
          {error}
        </p>
      )}
      {note && <p className="pf-ok">{note}</p>}

      {stage === 'edit' && (
        <div className="pf-compose__foot">
          <span className="pf-muted">{aiHint ? '✦ Vorschlag von Claude – lies und ändere ihn vor dem Senden' : `${draft.attachments.length ? formatBytes(totalBytes) + ' Anhänge · ' : ''}max. ${formatBytes(maxBytes)}`}</span>
          <div className="pf-actions">
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} id="c-files" />
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => fileRef.current?.click()}>
              Anhang hochladen
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={saveDraft}>
              Als Entwurf sichern
            </button>
            <button type="submit" className="btn btn--sm" disabled={limitReached}>
              {limitReached ? 'Tageslimit erreicht' : 'Senden …'}
            </button>
          </div>
        </div>
      )}

      {stage !== 'edit' && (
        <div className="pf-confirm" role="alertdialog" aria-labelledby="pf-confirm-title">
          <h4 id="pf-confirm-title">Wirklich senden?</h4>
          <dl>
            <dt>Von</dt>
            <dd>{status?.from || 'deiner iCloud-Adresse'}</dd>
            <dt>An</dt>
            <dd>{split(draft.to).join(', ')}</dd>
            {split(draft.cc).length > 0 && (
              <>
                <dt>Cc</dt>
                <dd>{split(draft.cc).join(', ')}</dd>
              </>
            )}
            {split(draft.bcc).length > 0 && (
              <>
                <dt>Bcc</dt>
                <dd>{split(draft.bcc).join(', ')}</dd>
              </>
            )}
            <dt>Betreff</dt>
            <dd>{draft.subject || '(kein Betreff)'}</dd>
            <dt>Anhänge</dt>
            <dd>{draft.attachments.length ? draft.attachments.map((a) => a.filename).join(', ') : 'keine'}</dd>
          </dl>
          <div className="pf-actions">
            <button type="button" className="btn btn--sm" onClick={send} disabled={stage === 'sending'} autoFocus>
              {stage === 'sending' ? 'Sendet …' : 'Jetzt senden'}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setStage('edit')} disabled={stage === 'sending'}>
              Zurück
            </button>
          </div>
          {status && (
            <span className="pf-muted">
              Heute gesendet: {status.sentToday} von {status.dailyLimit} · Kopie landet in „Gesendet“
            </span>
          )}
        </div>
      )}
    </form>
  )
}
