import type { Metadata } from 'next'
import { Download } from 'lucide-react'
import { BASE } from '@/lib/base'

export const metadata: Metadata = { title: 'Downloads', description: 'Files to keep: the database diagram, the questionnaire answers and the OpenAPI file.' }

const FILES = [
  ['MarichiHR-Database-Diagram.pdf', 'Database diagram', 'Every table in 11 area diagrams, with the newer collections and an appendix of all columns. PDF.'],
  ['MarichiHR-Technical-Questions-Plain.pdf', 'Technical questionnaire: plain answers', 'The 65 technical questions answered Yes or No in plain words. PDF.'],
  ['marichihr-integration-openapi.json', 'Integration API: OpenAPI file', 'For Postman, Swagger and code generators. The live version is at /api/v1/docs/openapi.json on the API server.'],
]

export default function Downloads() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-12 sm:px-8">
      <h1 className="font-display text-4xl font-semibold tracking-tight">Downloads</h1>
      <p className="mt-3 text-lg text-muted-foreground">Files that go with the documentation.</p>
      <ul className="mt-8 space-y-3">
        {FILES.map(([f, t, d]) => (
          <li key={f}><a href={`${BASE}/downloads/${f}`} className="flex items-start gap-4 rounded-xl border bg-card p-4 transition hover:border-primary/50"><Download className="mt-1 size-5 shrink-0" /><div><div className="font-medium">{t}</div><div className="text-sm text-muted-foreground">{d}</div><div className="mt-1 text-xs text-muted-foreground">{f}</div></div></a></li>
        ))}
      </ul>
    </div>
  )
}
