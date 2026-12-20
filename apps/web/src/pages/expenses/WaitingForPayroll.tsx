import { useAwaitingPayroll } from '../../lib/hooks/useExpenses'
import { money, fmtDate } from '../../lib/format'

// Finance: claims that are fully approved but not paid yet, and the reason any of them cannot be paid by the next payroll run.
export default function WaitingForPayroll() {
  const { data: claims = [], isLoading } = useAwaitingPayroll(true)
  if (isLoading || claims.length === 0) return null
  const stuck = claims.filter((c: any) => !c.canBePaid || c.problems?.length).length
  return (
    <section className="card" style={{ padding: 18, marginTop: 18 }}>
      <h3 style={{ fontSize: 15, margin: 0 }}>Approved, waiting for payroll <span className="pill ok" style={{ marginLeft: 6 }}>{claims.length}</span></h3>
      <p className="dim" style={{ fontSize: 13, margin: '4px 0 12px' }}>Payroll pays these in the next run. {stuck > 0 ? <strong>{stuck} of them need something sorted first.</strong> : 'None of them has a problem.'}</p>
      <div style={{ display: 'grid', gap: 8 }}>
        {claims.map((c: any) => (
          <div key={c.id} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'baseline', padding: '8px 0', borderTop: '1px solid var(--well)' }}>
            <strong>{c.employee?.firstName} {c.employee?.lastName}</strong>
            <span className="dim" style={{ fontSize: 12 }}>{c.category?.name} · {fmtDate(c.expenseDate)}</span>
            <span style={{ marginLeft: 'auto' }}>{money(c.homeAmount, c.homeCurrency)}</span>
            {c.problems?.length > 0 && <div style={{ flexBasis: '100%', display: 'grid', gap: 2 }}>{c.problems.map((p: string) => <span key={p} className={`pill ${c.canBePaid ? 'warn' : 'danger'}`} style={{ textTransform: 'none', whiteSpace: 'normal' }}>{p}</span>)}</div>}
          </div>
        ))}
      </div>
    </section>
  )
}
