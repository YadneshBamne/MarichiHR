'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useTheme } from 'next-themes'

// Draws a diagram written as text (a ```mermaid block). It loads the drawing library only when a page has a diagram, and
// redraws when the light or dark theme changes. If a diagram cannot be drawn, the text is shown instead of an empty box.
export function Mermaid({ chart }: { chart: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId().replace(/:/g, '')
  const { resolvedTheme } = useTheme()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const mermaid = (await import('mermaid')).default
        const dark = resolvedTheme === 'dark'
        mermaid.initialize({
          startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: 'inherit',
          themeVariables: dark
            ? { background: '#1b1b19', primaryColor: '#3a3320', primaryTextColor: '#f2ede2', primaryBorderColor: '#f6c343', lineColor: '#b8b2a3', secondaryColor: '#2a2a27', tertiaryColor: '#232321', textColor: '#f2ede2' }
            : { background: '#ffffff', primaryColor: '#fdf3d3', primaryTextColor: '#252523', primaryBorderColor: '#d9a920', lineColor: '#6b675c', secondaryColor: '#f6f1e8', tertiaryColor: '#ffffff', textColor: '#252523' },
        })
        const { svg } = await mermaid.render(`m${id}${dark ? 'd' : 'l'}`, chart)
        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg; setFailed(false)
          const el = ref.current.querySelector('svg')
          if (el && window.innerWidth < 768) { const w = el.viewBox?.baseVal?.width || 0; if (w) { el.style.minWidth = `${Math.min(w, 680)}px`; el.style.maxWidth = 'none' } } // phone: keep the text readable and scroll sideways
        }
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => { cancelled = true }
  }, [chart, id, resolvedTheme])

  if (failed) return <pre className="not-prose overflow-x-auto rounded-lg border bg-muted p-4 text-sm"><code>{chart}</code></pre>
  return <div ref={ref} className="my-6 flex overflow-x-auto rounded-xl border bg-card p-3 sm:p-4 [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-w-full" aria-label="Diagram" />
}
