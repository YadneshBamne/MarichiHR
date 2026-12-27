import Link from 'next/link'
import { ArrowRight, Layers, ShieldCheck, Users, Wallet, Plug, Server, BookOpen, Rocket } from 'lucide-react'
import { navTree } from '@/lib/docs'
import { SearchButton } from '@/components/docs/search'
import { Logo } from '@/components/docs/logo'

const ICONS: Record<string, typeof Layers> = { 'start-here': Rocket, architecture: Layers, security: ShieldCheck, modules: Users, payroll: Wallet, integration: Plug, operations: Server, reference: BookOpen }
const FACTS = [
  ['Many companies, one system', 'Every record belongs to one company and cannot be seen by another.'],
  ['Installable apps and plans', 'Leave, Attendance, Payroll, Expenses and Exits switch on per company.'],
  ['Two-person payroll', 'One Payroll admin approves, a different one confirms. Paid runs are locked.'],
  ['Encrypted where it counts', 'Bank and mobile money numbers, secrets and backups are encrypted.'],
  ['Tamper-evident audit log', 'Sealed in a hash chain and kept for seven years.'],
  ['Open to other systems', 'A versioned REST API, 24 signed webhook events, single sign-on and a test company.'],
]

export default function Home() {
  const tree = navTree()
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-8 sm:py-12">
      <section className="flex flex-col gap-6 pb-10">
        <div className="flex items-center gap-3"><Logo className="size-11" /><span className="font-display text-xl font-semibold">MarichiHR</span></div>
        <h1 className="font-display text-4xl font-semibold leading-[1.08] tracking-tight text-balance sm:text-6xl">How MarichiHR is built, and how it works.</h1>
        <p className="max-w-2xl text-base text-muted-foreground sm:text-lg">The complete technical documentation: the architecture, how data is kept apart and protected, every HR and payroll module, the integration API, and how the system is run. Written for architects, security reviewers, integration engineers and anyone who wants to know exactly what the product does.</p>
        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Link href="/start-here/introduction/" className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition hover:opacity-90">Start with the introduction <ArrowRight className="size-4" /></Link>
          <Link href="/architecture/overview/" className="inline-flex h-10 items-center gap-2 rounded-md border bg-card px-5 text-sm font-medium transition hover:bg-accent">Architecture overview</Link>
          <SearchButton label className="w-full sm:w-56" />
        </div>
      </section>

      <section className="grid gap-4 border-y py-8 sm:grid-cols-2 lg:grid-cols-3">
        {FACTS.map(([t, d]) => (<div key={t}><div className="font-display text-base font-semibold">{t}</div><p className="mt-1 text-sm text-muted-foreground">{d}</p></div>))}
      </section>

      <h2 className="mb-5 mt-12 font-display text-2xl font-semibold">Browse the documentation</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {tree.map((s) => {
          const Icon = ICONS[s.slug] ?? BookOpen
          return (
            <section key={s.slug} className="rounded-2xl border bg-card p-5 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent"><Icon className="size-5" /></div>
                <div><h3 className="font-display text-lg font-semibold">{s.title}</h3><p className="text-sm text-muted-foreground">{s.blurb}</p></div>
              </div>
              <ul className="mt-4 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
                {s.pages.map((p) => (<li key={p.href}><Link href={p.href} className="block truncate rounded px-1 py-0.5 text-foreground/80 hover:bg-accent hover:text-foreground">{p.title}</Link></li>))}
              </ul>
            </section>
          )
        })}
      </div>
    </div>
  )
}
