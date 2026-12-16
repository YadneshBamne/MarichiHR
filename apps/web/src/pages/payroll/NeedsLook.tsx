import { useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../../components/ui/Icon'

interface Group { key: string; title: string; why: string; severity: 'stop' | 'check' | 'info'; count: number; people: { id: string; name: string; code?: string; detail?: string }[]; tab?: string }
const TONE: Record<string, string> = { stop: 'danger', check: 'warn', info: 'mute' }

// What needs a look after a run, grouped by reason, each group says why and lists the people. It is saved with the run, so it is still here tomorrow.
export default function NeedsLook({ review, onTab }: { review: { groups: Group[]; needsLook: number; blockers: number }; onTab: (t: 'inputs') => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const look = review.groups.filter((g) => g.severity !== 'info')
  const info = review.groups.filter((g) => g.severity === 'info')
  const row = (g: Group) => (
    <section key={g.key} className="card" style={{ padding: 0, overflow: 'hidden' }}>
      <button type="button" onClick={() => setOpen({ ...open, [g.key]: !open[g.key] })} aria-expanded={!!open[g.key]} style={{ all: 'unset', boxSizing: 'border-box', display: 'flex', gap: 12, alignItems: 'center', width: '100%', padding: '14px 18px', cursor: 'pointer' }}>
        <span className={`pill ${TONE[g.severity]}`} style={{ minWidth: 32, justifyContent: 'center' }}>{g.count}</span>
        <span style={{ flex: 1, minWidth: 0 }}><strong>{g.title}</strong><br /><span className="dim" style={{ fontSize: 13 }}>{g.why}</span></span>
        {g.tab ? <span className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); onTab('inputs') }}>Open extra items</span> : g.people.length > 0 && <Icon name={open[g.key] ? 'chevronDown' : 'chevronRight'} size={16} className="muted" />}
      </button>
      {open[g.key] && g.people.length > 0 && (
        <div style={{ borderTop: '1px solid var(--line)', maxHeight: 360, overflowY: 'auto' }}>
          {g.people.map((p) => (
            <Link key={p.id + g.key} to={`/employees/${p.id}`} className="row-link" style={{ display: 'flex', gap: 10, padding: '9px 18px', fontSize: 13, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <strong>{p.name}</strong>{p.code && <span className="dim" style={{ fontSize: 11 }}>{p.code}</span>}{p.detail && <span className="dim">{p.detail}</span>}
            </Link>
          ))}
          {g.count > g.people.length && <div className="dim" style={{ padding: '8px 18px', fontSize: 12 }}>Showing {g.people.length} of {g.count}.</div>}
        </div>
      )}
    </section>
  )
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {look.length === 0 && <div className="card" style={{ padding: 22 }}><strong>Nothing needs a look.</strong><div className="dim" style={{ fontSize: 13, marginTop: 4 }}>Everyone in the run has what payroll needs, and no pay moved by more than the limit.</div></div>}
      {look.map(row)}
      {info.length > 0 && <h3 style={{ fontSize: 14, margin: '10px 0 0' }} className="dim">For your information</h3>}
      {info.map(row)}
    </div>
  )
}
