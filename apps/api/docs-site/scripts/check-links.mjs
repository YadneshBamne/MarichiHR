// Checks every internal link and every page header in /content. Run with: npm run check
import fs from 'node:fs'
import path from 'node:path'
import { parseFront } from './front.mjs'

const root = path.join(process.cwd(), 'content')
const pages = new Set(), problems = [], anchors = new Map()
const slugify = (t) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
const idsOf = (body) => { const seen = new Map(), out = new Set(); let fence = false; for (const l of body.split('\n')) { if (/^```/.test(l)) fence = !fence; if (fence) continue; const m = /^#{2,6}\s+(.+?)\s*#*\s*$/.exec(l); if (!m) continue; let id = slugify(m[1].replace(/[`*_]/g, '')); const n = seen.get(id) ?? 0; seen.set(id, n + 1); if (n) id = `${id}-${n}`; out.add(id) } return out }
const files = []
for (const s of fs.readdirSync(root)) { const d = path.join(root, s); if (!fs.statSync(d).isDirectory()) continue; for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.md'))) { const p = `/${s}/${f.replace(/\.md$/, '')}`; pages.add(p); files.push([s, f]); anchors.set(p, idsOf(parseFront(fs.readFileSync(path.join(d, f), 'utf8')).content)) } }
const extra = ['/', '/downloads']
for (const [s, f] of files) {
  const { data, content } = parseFront(fs.readFileSync(path.join(root, s, f), 'utf8'))
  for (const k of ['title', 'description', 'order']) if (data[k] === undefined) problems.push(`${s}/${f}: missing ${k}`)
  if (/^#\s/m.test(content.replace(/```[\s\S]*?```/g, ''))) problems.push(`${s}/${f}: has an H1 heading (the title is shown by the site)`)
  for (const m of content.replace(/```[\s\S]*?```/g, '').matchAll(/\]\((\/[^)\s]*)\)/g)) {
    const url = m[1].split('#')[0].replace(/\/$/, '')
    if (/^\/downloads\/./.test(url) || url.startsWith('/api/') || url === '' || extra.includes(url)) continue
    if (!pages.has(url)) { problems.push(`${s}/${f}: broken link ${m[1]}`); continue }
    const frag = m[1].split('#')[1]
    if (frag && !anchors.get(url).has(frag)) problems.push(`${s}/${f}: no such section ${m[1]}`)
  }
}
console.log(`${files.length} pages checked`)
if (problems.length) { console.log(problems.join('\n')); process.exit(1) }
console.log('all links and headers are fine')
