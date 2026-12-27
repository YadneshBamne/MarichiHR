import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { allDocs, getDoc, hrefOf } from '@/lib/docs'
import { SECTIONS } from '@/lib/sections'
import { Markdown } from '@/components/docs/markdown'
import { Toc } from '@/components/docs/toc'

export const dynamicParams = false
export function generateStaticParams() { return allDocs().map((d) => ({ section: d.section, slug: d.slug })) }

export async function generateMetadata({ params }: { params: Promise<{ section: string; slug: string }> }): Promise<Metadata> {
  const { section, slug } = await params
  const d = getDoc(section, slug)
  return d ? { title: d.title, description: d.description } : {}
}

export default async function DocPage({ params }: { params: Promise<{ section: string; slug: string }> }) {
  const { section, slug } = await params
  const doc = getDoc(section, slug)
  if (!doc) notFound()
  const docs = allDocs(), i = docs.findIndex((d) => d.section === section && d.slug === slug)
  const prev = docs[i - 1], next = docs[i + 1]
  const sec = SECTIONS.find((s) => s.slug === section)!
  const minutes = Math.max(1, Math.round(doc.words / 200))
  return (
    <div className="mx-auto flex w-full max-w-6xl gap-10 px-4 py-6 sm:px-8 sm:py-10">
      <article className="min-w-0 flex-1">
        <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground"><Link href="/" className="hover:text-foreground">Docs</Link><ChevronRight className="size-3.5" /><span>{sec.title}</span></div>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{doc.title}</h1>
        {doc.description && <p className="mt-3 text-base text-muted-foreground sm:text-lg">{doc.description}</p>}
        <div className="mt-3 text-xs text-muted-foreground">{minutes} min read</div>
        <div className="mt-8"><Markdown source={doc.body} /></div>
        <nav className="mt-16 grid gap-3 border-t pt-6 sm:grid-cols-2" aria-label="Previous and next page">
          {prev ? <Link href={hrefOf(prev)} className="group rounded-xl border bg-card p-4 transition hover:border-primary/50"><div className="flex items-center gap-1 text-xs text-muted-foreground"><ChevronLeft className="size-3.5" />Previous</div><div className="mt-1 font-medium group-hover:underline">{prev.title}</div></Link> : <span />}
          {next ? <Link href={hrefOf(next)} className="group rounded-xl border bg-card p-4 text-right transition hover:border-primary/50"><div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">Next<ChevronRight className="size-3.5" /></div><div className="mt-1 font-medium group-hover:underline">{next.title}</div></Link> : <span />}
        </nav>
      </article>
      <aside className="hidden w-60 shrink-0 xl:block"><Toc headings={doc.headings} /></aside>
    </div>
  )
}
