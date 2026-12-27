import fs from 'node:fs'
import path from 'node:path'
import { parseFront } from './front'
import { SECTIONS } from './sections'

// Reads the markdown pages in /content at build time. Folder = section, file name = page.
const ROOT = path.join(process.cwd(), 'content')

export interface Heading { id: string; text: string; level: 2 | 3 }
export interface Doc { section: string; slug: string; title: string; description: string; order: number; body: string; headings: Heading[]; words: number }

// GitHub-style heading ids, the same ones rehype-slug makes
export const slugify = (s: string) => s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')

function headingsOf(body: string): Heading[] {
  const out: Heading[] = []
  const seen = new Map<string, number>()
  let fence = false
  for (const line of body.split('\n')) {
    if (/^```/.test(line)) fence = !fence
    if (fence) continue
    const m = /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line)
    if (!m) continue
    const text = m[2].replace(/[`*_]/g, '')
    let id = slugify(text)
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    if (n) id = `${id}-${n}`
    out.push({ id, text, level: m[1].length as 2 | 3 })
  }
  return out
}

export function allDocs(): Doc[] {
  const docs: Doc[] = []
  for (const s of SECTIONS) {
    const dir = path.join(ROOT, s.slug)
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
      const { data, content } = parseFront(fs.readFileSync(path.join(dir, f), 'utf8'))
      docs.push({
        section: s.slug, slug: f.replace(/\.md$/, ''), title: String(data.title ?? f), description: String(data.description ?? ''), order: Number(data.order ?? 99),
        body: content, headings: headingsOf(content), words: content.split(/\s+/).filter(Boolean).length,
      })
    }
  }
  return docs.sort((a, b) => SECTIONS.findIndex((s) => s.slug === a.section) - SECTIONS.findIndex((s) => s.slug === b.section) || a.order - b.order || a.title.localeCompare(b.title))
}

export const getDoc = (section: string, slug: string) => allDocs().find((d) => d.section === section && d.slug === slug)

export function navTree() {
  const docs = allDocs()
  return SECTIONS.map((s) => ({ ...s, pages: docs.filter((d) => d.section === s.slug).map((d) => ({ title: d.title, href: `/${d.section}/${d.slug}/` })) })).filter((s) => s.pages.length)
}
export const hrefOf = (d: Doc) => `/${d.section}/${d.slug}/`
