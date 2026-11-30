// ===========================================================================
// Mailtext lesbar machen: HTML → Klartext, Vorschau kürzen.
// Das Frontend rendert nie HTML aus Mails – nur diesen Klartext.
// ===========================================================================

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', zwnj: '', zwj: '',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á', ccedil: 'ç', ntilde: 'ñ',
  euro: '€', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', sbquo: '‚',
  bull: '•', middot: '·', deg: '°', sect: '§', para: '¶', times: '×', divide: '÷', thinsp: ' ', ensp: ' ', emsp: ' '
}

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    }
    return Object.prototype.hasOwnProperty.call(NAMED, code) ? NAMED[code] : all
  })
}

// Unsichtbare Zeichen, mit denen Newsletter Vorschauzeilen auffüllen.
const INVISIBLE = /[​-‍⁠﻿͏­؜᠎]/g

/** Zeilenumbrüche vereinheitlichen, Leerraum aufräumen, max. eine Leerzeile. */
export function cleanText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function htmlToText(html) {
  let s = String(html || '')
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/<(head|style|script|title|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  // Links: sichtbaren Text behalten, Ziel nur wenn es sich vom Text unterscheidet.
  s = s.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (all, href, inner) => {
    const label = inner.replace(/<[^>]+>/g, '').trim()
    if (!label) return ''
    if (/^(mailto:|#|javascript:)/i.test(href) || decodeEntities(label) === decodeEntities(href)) return label
    return `${label} (${href})`
  })
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<li\b[^>]*>/gi, '\n• ')
  s = s.replace(/<\/(p|div|h[1-6]|tr|table|section|article|header|footer|blockquote|ul|ol)\s*>/gi, '\n')
  s = s.replace(/<(p|div|h[1-6]|tr|table|blockquote|ul|ol)\b[^>]*>/gi, '\n')
  s = s.replace(/<\/t[dh]\s*>/gi, ' ')
  s = s.replace(/<[^>]+>/g, '')
  return cleanText(decodeEntities(s))
}

/** Kurze einzeilige Vorschau (wie im MCP: 300 Zeichen). */
export function previewOf(text, max = 300) {
  const flat = cleanText(text).replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()} …`
}
