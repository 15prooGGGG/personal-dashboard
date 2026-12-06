import { useEffect, useState } from 'react'
import PageSection from '../components/PageSection.tsx'
import { TodoIcon } from '../components/icons.tsx'
import type { Todo } from '../types.ts'

export default function TodoSection() {
  const [todos, setTodos] = useState<Todo[]>([])
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Speicherfehler bei einzelnen Aktionen – die Liste bleibt sichtbar.
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/todos')
      .then((r) => {
        if (!r.ok) throw new Error('Fehler')
        return r.json()
      })
      .then((d) => setTodos(d.todos ?? []))
      .catch(() => setError('Liste gerade nicht verfügbar.'))
      .finally(() => setLoading(false))
  }, [])

  async function add(e: React.FormEvent) {
    e.preventDefault()
    const value = text.trim()
    if (!value) return
    setSaveError(null)
    try {
      const res = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: value })
      })
      if (!res.ok) throw new Error('Fehler')
      const created = (await res.json()) as Todo
      setTodos((list) => [...list, created])
      // Eingabe erst nach Erfolg leeren – bei Fehler bleibt der Text stehen.
      setText('')
    } catch {
      setSaveError('Konnte nicht speichern.')
    }
  }

  async function toggle(todo: Todo) {
    const done = !todo.done
    const revert = () => setTodos((list) => list.map((t) => (t.id === todo.id ? { ...t, done: !done } : t)))
    setSaveError(null)
    setTodos((list) => list.map((t) => (t.id === todo.id ? { ...t, done } : t)))
    try {
      const res = await fetch(`/api/todos/${todo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ done })
      })
      if (!res.ok) throw new Error('Fehler')
    } catch {
      revert()
      setSaveError('Konnte nicht speichern.')
    }
  }

  async function remove(todo: Todo) {
    const index = todos.findIndex((t) => t.id === todo.id)
    setSaveError(null)
    setTodos((list) => list.filter((t) => t.id !== todo.id))
    try {
      const res = await fetch(`/api/todos/${todo.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('Fehler')
    } catch {
      // Aufgabe an ihrer alten Stelle wieder einblenden.
      setTodos((list) => {
        const next = [...list]
        next.splice(index, 0, todo)
        return next
      })
      setSaveError('Konnte nicht löschen.')
    }
  }

  const sorted = [...todos].sort((a, b) => Number(a.done) - Number(b.done))
  const openCount = todos.filter((t) => !t.done).length

  return (
    <PageSection title="To-Do" icon={TodoIcon} note={`${openCount} offen · heute`}>
      <div className="card">
        <form className="todoform" onSubmit={add}>
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Neue Aufgabe für heute …"
            maxLength={200}
            aria-label="Neue Aufgabe"
          />
          <button className="btn" type="submit">
            Hinzufügen
          </button>
        </form>

        {saveError && (
          <p className="todohint" role="alert">
            {saveError}
          </p>
        )}

        {loading ? (
          <div className="state">Lädt …</div>
        ) : error ? (
          <div className="state">{error}</div>
        ) : todos.length === 0 ? (
          <div className="state">Noch nichts geplant. Trag deine erste Aufgabe ein.</div>
        ) : (
          <ul className="rows">
            {sorted.map((t) => (
              <li className="todo" key={t.id}>
                <button
                  className={`todo__check ${t.done ? 'is-done' : ''}`}
                  onClick={() => toggle(t)}
                  role="checkbox"
                  aria-checked={t.done}
                  aria-label={t.done ? 'Als offen markieren' : 'Als erledigt markieren'}
                >
                  {t.done && (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12 5 5L20 6" />
                    </svg>
                  )}
                </button>
                <span className={`todo__text ${t.done ? 'is-done' : ''}`}>{t.text}</span>
                <button className="todo__del" onClick={() => remove(t)} aria-label="Aufgabe löschen">
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <p className="todohint">
          Offene Aufgaben bleiben über Nacht stehen. Erledigte werden am nächsten Tag entfernt.
        </p>
      </div>
    </PageSection>
  )
}
