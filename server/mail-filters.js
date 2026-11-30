// ===========================================================================
// Themen-Filter für „Wichtige Mails“ (Startseite + Postfach-Tab).
// Zusammengeführt aus der bisherigen Liste und der config.json des Mac-MCP
// „iCloud Briefing“ (Stand 21.11.26).
//
// Eine Mail ist wichtig, wenn
//   - die Absender-Domain zu einem Thema gehört (auch Subdomains), oder
//   - ein Stichwort am WORTANFANG im Betreff oder Absendernamen steht
//     („klausur“ trifft „Klausurtermine“, aber nicht „Nachklausur“ mitten im
//     Wort); ein „$“ am Ende heißt GANZES Wort („test$“ trifft „Mathe-Test“,
//     aber nicht „Testabo“ – sonst landet Werbung unter Schule), oder
//   - sie in Mail geflaggt ist.
// Reihenfolge der Themen = Vorrang (Schule vor allgemeinem „Wichtig“).
// ===========================================================================

export const MAIL_TOPICS = [
  {
    id: 'schule',
    label: 'Schule',
    domains: ['schule.hessen.de', 'lanis-system.de'],
    keywords: [
      'schule',
      'einhardschule',
      'gymnasium',
      'vertretung',
      'vertretungsplan',
      'klausur',
      'stundenplan',
      'elternabend',
      'zeugnis',
      'unterricht',
      'schulleitung',
      'sekretariat',
      'oberstufe',
      'studienfahrt',
      'klassenfahrt',
      'wandertag',
      'abitur',
      'hausaufgabe',
      'facharbeit',
      'schulportal',
      'iserv',
      'moodle',
      'test$',
      'abgabe'
    ],
    senders: []
  },
  {
    id: 'fahrschule',
    label: 'Fahrschule',
    domains: ['fahrschulcockpit.de'],
    keywords: ['fahrstunde', 'fahrschule', 'führerschein', 'fahrprüfung'],
    senders: []
  },
  {
    id: 'finanzen',
    label: 'Finanzen',
    domains: ['extraetf.com', 'onvista.de', 'plus500.com'],
    keywords: [],
    senders: []
  },
  {
    id: 'newsletter',
    label: 'Newsletter',
    domains: ['newsletter.finanzfluss.de', 'newsletter.finanztip.de', 'briefing.handelsblatt.com', 'newsletter.wiwo.de'],
    keywords: [],
    senders: []
  },
  {
    id: 'wichtig',
    label: 'Wichtig',
    domains: [],
    keywords: ['wichtig', 'dringend', 'frist', 'deadline', 'erinnerung', 'einladung', 'rechnung'],
    senders: []
  }
]

// Zusätzlich zu den Themen immer auch manuell geflaggte Mails zeigen.
export const INCLUDE_FLAGGED = true

// Wie viele der neuesten Posteingang-Nachrichten durchsucht werden.
export const SCAN_RECENT = 80

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const keywordRe = new Map()

/** Stichwort am Wortanfang (Buchstaben/Ziffern inkl. Umlaute davor zählen als Wortinneres). */
export function matchesKeyword(keyword, text) {
  if (!keywordRe.has(keyword)) {
    const whole = keyword.endsWith('$')
    const word = escapeRe(whole ? keyword.slice(0, -1) : keyword)
    keywordRe.set(keyword, new RegExp(`(?:^|[^\\p{L}\\p{N}])${word}${whole ? '(?![\\p{L}\\p{N}])' : ''}`, 'iu'))
  }
  return keywordRe.get(keyword).test(text)
}

export function senderDomain(address) {
  const m = /@([^@\s>]+)\s*>?\s*$/.exec(String(address || ''))
  return m ? m[1].toLowerCase() : ''
}

const domainMatches = (domain, wanted) => domain === wanted || domain.endsWith(`.${wanted}`)

// Ordnet einer Mail ein Thema zu (oder null). subject/from = Strings.
export function matchTopic(subject, fromAddress, fromName) {
  const address = String(fromAddress || '').toLowerCase()
  const domain = senderDomain(address)
  const text = `${subject || ''} ${fromName || ''}`
  for (const topic of MAIL_TOPICS) {
    if (domain && topic.domains.some((d) => domainMatches(domain, d))) return topic.label
    if (topic.senders.some((s) => address === s.toLowerCase())) return topic.label
    if (topic.keywords.some((k) => matchesKeyword(k, text))) return topic.label
  }
  return null
}
