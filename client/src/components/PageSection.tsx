import type { ReactNode } from 'react'
import type { IconComponent } from '../types.ts'

// Einheitlicher Kopf für einen Bereich (Kalender, Mail, News, To-Do).
export default function PageSection({
  title,
  icon: Icon,
  note,
  action,
  children
}: {
  title: string
  icon?: IconComponent
  note?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="sec">
      <div className="sec__head">
        <h2 className="sec__title">
          {Icon && (
            <span className="sec__icon">
              <Icon width={18} height={18} />
            </span>
          )}
          {title}
        </h2>
        {(note || action) && (
          <span className="sec__aside">
            {note && <span className="sec__note">{note}</span>}
            {action}
          </span>
        )}
      </div>
      {children}
    </section>
  )
}
