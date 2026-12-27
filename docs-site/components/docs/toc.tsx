'use client'

import { useEffect, useState } from 'react'
import type { Heading } from '@/lib/docs'

// "On this page": the headings of the current page, with the one being read highlighted.
export function Toc({ headings }: { headings: Heading[] }) {
  const [active, setActive] = useState(headings[0]?.id)
  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter(Boolean) as HTMLElement[]
    if (!els.length) return
    const io = new IntersectionObserver((entries) => { const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (vis) setActive(vis.target.id) }, { rootMargin: '-72px 0px -70% 0px' })
    els.forEach((e) => io.observe(e))
    return () => io.disconnect()
  }, [headings])
  if (headings.length < 2) return null
  return (
    <nav aria-label="On this page" className="sticky top-20 max-h-[calc(100vh-7rem)] overflow-y-auto text-sm">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">On this page</div>
      <ul className="space-y-1 border-l">
        {headings.map((h) => (
          <li key={h.id}>
            <a href={`#${h.id}`} className={`-ml-px block border-l py-0.5 transition-colors ${h.level === 3 ? 'pl-6' : 'pl-3'} ${active === h.id ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>{h.text}</a>
          </li>
        ))}
      </ul>
    </nav>
  )
}
