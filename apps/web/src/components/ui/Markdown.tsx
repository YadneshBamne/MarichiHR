import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

// ─── Markdown (a safe subset, built as React elements: no HTML is ever injected) ─────────────────────────
// **bold**, _italic_, `code`, [text](https://… or /path), "- " lists, blank lines between paragraphs
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|_[^_\s][^_]*_|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/|\/(?!\/))[^)\s]+\))/g
  let last = 0, m: RegExpExecArray | null, k = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    if (t.startsWith('**')) out.push(<strong key={k++}>{t.slice(2, -2)}</strong>)
    else if (t.startsWith('_')) out.push(<em key={k++}>{t.slice(1, -1)}</em>)
    else if (t.startsWith('`')) out.push(<code key={k++} style={{ background: 'var(--well)', padding: '1px 5px', borderRadius: 6, fontSize: '0.92em' }}>{t.slice(1, -1)}</code>)
    else {
      const [, label, href] = t.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!
      out.push(href.startsWith('/') && !href.startsWith('//') ? <Link key={k++} className="link" to={href}>{label}</Link> : <a key={k++} className="link" href={href} target="_blank" rel="noopener noreferrer">{label}</a>)
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
export function Md({ text, size = 15 }: { text: string; size?: number }) {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/)
  return (
    <div style={{ display: 'grid', gap: 10, fontSize: size, lineHeight: 1.55, overflowWrap: 'anywhere' }}>
      {blocks.map((b, i) => {
        const lines = b.split('\n')
        if (lines.every((l) => /^\s*\d+[.)] /.test(l))) return <ol key={i} style={{ paddingLeft: 22, margin: 0, display: 'grid', gap: 4 }}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*\d+[.)] /, ''))}</li>)}</ol>
        if (lines.every((l) => /^\s*[-*] /.test(l))) return <ul key={i} style={{ paddingLeft: 20, margin: 0 }}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*[-*] /, ''))}</li>)}</ul>
        return <p key={i} style={{ margin: 0 }}>{lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l)}</Fragment>)}</p>
      })}
    </div>
  )
}
