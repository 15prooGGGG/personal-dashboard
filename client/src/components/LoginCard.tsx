import { useState } from 'react'
import { api } from '../lib/mailApi.ts'

// Anmeldung für geschützte Bereiche (zuerst: Postfach). Das Passwort liegt auf
// dem Server in data/DASHBOARD-LOGIN.txt; im Browser bleibt nur ein
// HttpOnly-Cookie (30 Tage).
export default function LoginCard({ onLoggedIn, lead }: { onLoggedIn: () => void; lead: string }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!password || busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/api/auth/login', { method: 'POST', json: { password } })
      setPassword('')
      onLoggedIn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card login" onSubmit={submit}>
      <h3 className="login__title">Anmelden</h3>
      <p className="login__lead">{lead}</p>
      <label className="login__label" htmlFor="login-pw">
        Passwort
      </label>
      <input
        id="login-pw"
        className="pf-input"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        aria-describedby={error ? 'login-err' : undefined}
        autoFocus
      />
      {error && (
        <p className="login__err" id="login-err" role="alert">
          {error}
        </p>
      )}
      <button className="btn" type="submit" disabled={busy || !password}>
        {busy ? 'Prüfe …' : 'Anmelden'}
      </button>
      <p className="login__hint">Angemeldet bleibst du 30 Tage auf diesem Gerät.</p>
    </form>
  )
}
