// Builds lib/search-index.json from the markdown pages: one entry per page and per heading, so search can jump straight to a section.
import fs from 'node:fs'
import path from 'node:path'
import { parseFront } from './front.mjs'

const root = path.join(process.cwd(), 'content')
const slugify = (s) => s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
const plain = (s) => s.replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_>#|]/g, ' ').replace(/\s+/g, ' ').trim()
const entries = []
for (const section of fs.existsSync(root) ? fs.readdirSync(root) : []) {
  const dir = path.join(root, section)
  if (!fs.statSync(dir).isDirectory()) continue
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const { data, content } = parseFront(fs.readFileSync(path.join(dir, f), 'utf8'))
    const href = `/${section}/${f.replace(/\.md$/, '')}/`
    entries.push({ title: data.title, section, href, text: `${data.description ?? ''} ${plain(content.split(/^##\s/m)[0])}`.slice(0, 900) })
    const seen = new Map()
    let fence = false
    const parts = content.split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (/^```/.test(parts[i])) fence = !fence
      if (fence) continue
      const m = /^##\s+(.+?)\s*$/.exec(parts[i])
      if (!m) continue
      const text = m[1].replace(/[`*_]/g, '')
      let id = slugify(text); const n = seen.get(id) ?? 0; seen.set(id, n + 1); if (n) id = `${id}-${n}`
      const next = parts.slice(i + 1).findIndex((l) => /^##\s/.test(l))
      const body = parts.slice(i + 1, next < 0 ? undefined : i + 1 + next).join('\n')
      entries.push({ title: `${data.title}: ${text}`, section, href: `${href}#${id}`, text: plain(body).slice(0, 600) })
    }
  }
}
fs.writeFileSync(path.join(process.cwd(), 'public', 'search-index.json'), JSON.stringify(entries))
console.log(`search index: ${entries.length} entries`)
