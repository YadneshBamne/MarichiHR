'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BASE } from '@/lib/base'
import { Search as SearchIcon, FileText } from 'lucide-react'
import { CommandDialog, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'

interface Entry { title: string; section: string; href: string; text: string }

// Search across every page and section heading. Opens with the button or Ctrl/Cmd+K. The index is a small file made at build time.
export function SearchButton({ className = '', label = false }: { className?: string; label?: boolean }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [index, setIndex] = useState<Entry[] | null>(null)
  const router = useRouter()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (open && !index) fetch(`${BASE}/search-index.json`).then((r) => r.json()).then(setIndex).catch(() => setIndex([]))
  }, [open, index])

  const results = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    if (!terms.length || !index) return []
    return index
      .map((e) => {
        const t = e.title.toLowerCase(), x = e.text.toLowerCase()
        let score = 0
        for (const w of terms) { if (t.includes(w)) score += 10; if (x.includes(w)) score += 2; else if (!t.includes(w)) return { e, score: -1 } }
        return { e, score }
      })
      .filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, 12).map((r) => r.e)
  }, [q, index])

  const snippet = (e: Entry) => {
    const w = q.toLowerCase().split(/\s+/).filter(Boolean)[0]
    const i = w ? e.text.toLowerCase().indexOf(w) : -1
    const s = e.text.slice(Math.max(0, i - 40), Math.max(0, i - 40) + 120)
    return (i > 40 ? '…' : '') + s + (e.text.length > 120 ? '…' : '')
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`flex h-9 items-center gap-2 rounded-md border bg-background px-3 text-sm text-muted-foreground transition hover:bg-accent ${className}`} aria-label="Search the documentation">
        <SearchIcon className="size-4" /><span className={label ? '' : 'hidden sm:inline'}>Search the docs</span><kbd className="ml-auto hidden rounded border bg-muted px-1.5 text-[10px] sm:inline">Ctrl K</kbd>
      </button>
      <CommandDialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }} shouldFilter={false}>
        <CommandInput placeholder="Search pages and sections…" value={q} onValueChange={setQ} />
        <CommandList>
          {q.trim() && !results.length && <CommandEmpty>{index ? 'Nothing found.' : 'Loading…'}</CommandEmpty>}
          {!q.trim() && <div className="p-6 text-center text-sm text-muted-foreground">Type a word such as payroll, tenant, webhook or backup.</div>}
          {results.length > 0 && (
            <CommandGroup heading="Results">
              {results.map((r) => (
                <CommandItem key={r.href} value={r.href} onSelect={() => { setOpen(false); setQ(''); router.push(r.href) }} className="items-start gap-3">
                  <FileText className="mt-0.5 size-4 shrink-0 opacity-60" />
                  <div className="min-w-0"><div className="truncate font-medium">{r.title}</div><div className="line-clamp-2 text-xs text-muted-foreground">{snippet(r)}</div></div>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </CommandDialog>
    </>
  )
}
