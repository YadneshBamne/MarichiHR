import Link from 'next/link'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeSlug from 'rehype-slug'
import rehypeHighlight from 'rehype-highlight'
import { Info, TriangleAlert, Hammer, Lightbulb } from 'lucide-react'
import { Mermaid } from './mermaid'
import { BASE } from '@/lib/base'

// Turns a page's markdown into the page body: headings with anchors, tables, highlighted code, diagrams and callouts.
const text = (n: any): string => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(text).join('') : n?.props?.children ? text(n.props.children) : '')

const CALLOUTS: Record<string, { icon: typeof Info; cls: string }> = {
  note: { icon: Info, cls: 'border-sky-400/60 bg-sky-50 dark:bg-sky-950/30' },
  important: { icon: TriangleAlert, cls: 'border-amber-400/70 bg-amber-50 dark:bg-amber-950/30' },
  'not built yet': { icon: Hammer, cls: 'border-rose-400/60 bg-rose-50 dark:bg-rose-950/30' },
  tip: { icon: Lightbulb, cls: 'border-emerald-400/60 bg-emerald-50 dark:bg-emerald-950/30' },
}

const components: Components = {
  a({ href: h = '', children }) {
    let href = h
    if (href.startsWith('/') && !href.startsWith('/api/') && !/\.(pdf|json|png|zip)$/.test(href)) return <Link href={href.endsWith('/') || href.includes('#') || href.includes('?') ? href : `${href}/`}>{children}</Link>
    const external = /^https?:/.test(href)
    if (href.startsWith('/downloads/') ) href = BASE + href // a file in this site's public folder
    return <a href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{children}</a>
  },
  pre({ children }) {
    const code: any = Array.isArray(children) ? children[0] : children
    const cls: string = code?.props?.className ?? ''
    if (/language-mermaid/.test(cls)) return <Mermaid chart={text(code.props.children).trim()} />
    return <pre>{children}</pre>
  },
  table({ children }) {
    return <div className="table-scroll my-6 overflow-x-auto rounded-lg border"><table>{children}</table></div>
  },
  blockquote({ children }) {
    const first = (Array.isArray(children) ? children : [children]).find((c: any) => c && c.type === 'p') as any
    const lead = text(first?.props?.children).match(/^\s*(Note|Important|Not built yet|Tip)\s*:/i)
    const kind = lead ? lead[1].toLowerCase() : null
    const c = kind ? CALLOUTS[kind] : null
    if (!c) return <blockquote>{children}</blockquote>
    const Icon = c.icon
    return <div className={`not-prose my-6 flex gap-3 rounded-lg border-l-4 p-4 text-[0.95rem] leading-relaxed ${c.cls}`}><Icon className="mt-0.5 size-5 shrink-0 opacity-70" /><div className="callout min-w-0">{children}</div></div>
  },
}

export function Markdown({ source }: { source: string }) {
  return (
    <div className="prose-docs">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSlug, [rehypeHighlight, { detect: false, plainText: ['mermaid'] }]]} components={components}>{source}</ReactMarkdown>
    </div>
  )
}
