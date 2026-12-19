import { Marked } from 'marked'

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return esc(text)
    },
    link({ href, title, text }) {
      const safeHref = href && /^(https?:|mailto:)/i.test(href) ? esc(href) : '#'
      const t = title ? ` title="${esc(title)}"` : ''
      return `<a href="${safeHref}" data-ext="1"${t}>${text}</a>`
    },
    code({ text, lang }) {
      const language = (lang || '').trim().split(/\s+/)[0] || 'text'
      return `<div class="code-block"><div class="code-head"><span>${esc(language)}</span><button class="copy-code-btn" type="button">複製</button></div><pre><code>${esc(
        text
      )}</code></pre></div>`
    }
  }
})

function balanceCodeFences(src: string): string {
  const fences = src.match(/^```/gm)
  if (fences && fences.length % 2 === 1) {
    return `${src}\n\`\`\``
  }
  return src
}

export function renderMarkdown(src: string, streaming = false): string {
  if (!src.trim()) return ''
  try {
    const input = streaming ? balanceCodeFences(src) : src
    return md.parse(input) as string
  } catch {
    return `<p>${esc(src)}</p>`
  }
}

const CURSOR_HTML = '<span class="stream-cursor" aria-hidden="true"></span>'

export function injectStreamCursor(html: string): string {
  if (!html) return CURSOR_HTML
  const re = /(<\/(?:p|li|h[1-6]|blockquote)>|<\/code><\/pre><\/div>)/g
  let lastMatch: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    lastMatch = m
  }
  if (!lastMatch) return `${html}${CURSOR_HTML}`
  const idx = lastMatch.index
  return `${html.slice(0, idx)}${CURSOR_HTML}${html.slice(idx)}`
}
