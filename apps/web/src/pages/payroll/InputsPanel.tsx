import { useEffect, useState } from 'react'
import { useCycleInputs, useInputTypes, useAddInput, useApproveInput } from '../../lib/hooks/usePayroll'
import { useEmployees } from '../../lib/hooks/useEmployees'
import { useAuth } from '../../contexts/AuthContext'
import { money } from '../../lib/format'

// Extra items for one run: a bonus, an allowance, a deduction. Each is added by one Payroll admin and approved by another (when the company
// uses two approvers), and only approved items are in the pay when you calculate.
export default function InputsPanel({ cycleId, editable, currency, approvalMode }: { cycleId: string; editable: boolean; currency: string; approvalMode?: string }) {
  const { user, hasRole } = useAuth()
  const canAdd = hasRole('payroll_admin')
  const { data: inputs = [] } = useCycleInputs(cycleId)
  const { data: types = [] } = useInputTypes()
  const add = useAddInput(cycleId)
  const approve = useApproveInput(cycleId)
  const [who, setWho] = useState<{ id: string; name: string } | null>(null)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [form, setForm] = useState({ inputTypeId: '', amount: '', description: '' })
  const [error, setError] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 250); return () => clearTimeout(t) }, [search])
  // anyone in the company can be picked: the list is searched on the server as you type
  const found = useEmployees({ search: q, limit: 8, status: 'active' }, !!q && !who)
  const matches: any[] = q && !who ? found.data?.data ?? [] : []
  const pending = inputs.filter((i: any) => !i.approvedBy)
  const selfOk = approvalMode === 'one'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('')
    if (!who) return setError('Pick a person first')
    try { await add.mutateAsync({ employeeId: who.id, inputTypeId: form.inputTypeId, amount: parseFloat(form.amount), description: form.description || undefined }); setForm({ inputTypeId: '', amount: '', description: '' }); setWho(null); setSearch(''); setQ('') } catch (err: any) { setError(err?.response?.data?.message || 'Could not add the item') }
  }
  const doApprove = async (id: string) => { setError(''); try { await approve.mutateAsync(id) } catch (err: any) { setError(err?.response?.data?.message || 'Could not approve it') } }
  const kind = (t: any) => (t?.category === 'deductions' ? 'Takes from pay' : 'Adds to pay')

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {pending.length > 0 && <div className="pill warn" style={{ whiteSpace: 'normal', textTransform: 'none', display: 'block', padding: '10px 14px' }}><strong>{pending.length} item{pending.length === 1 ? ' is' : 's are'} waiting for approval and not in the pay yet.</strong> {selfOk ? 'Approve them, then calculate pay again.' : 'A different Payroll admin must approve them, then calculate pay again.'}</div>}
      {editable && canAdd && (
        <form onSubmit={submit} className="card" style={{ padding: 18, display: 'grid', gap: 12 }}>
          <h3 style={{ fontSize: 16 }}>Add an extra item</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, alignItems: 'end' }}>
            <div className="field" style={{ position: 'relative' }}>
              <label htmlFor="ii-who">Person</label>
              {who ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="pill honey">{who.name}</span><button type="button" className="link" onClick={() => { setWho(null); setSearch('') }}>Change</button></div>
                : <input id="ii-who" className="input" autoComplete="off" placeholder="Start typing a name" value={search} onChange={(e) => setSearch(e.target.value)} />}
              {matches.length > 0 && <ul role="listbox" style={{ position: 'absolute', zIndex: 5, top: '100%', left: 0, right: 0, margin: 0, padding: 4, listStyle: 'none', background: 'var(--card-2)', border: '1px solid var(--line)', borderRadius: 12, boxShadow: 'var(--shadow)' }}>
                {matches.map((m) => <li key={m.id}><button type="button" className="row-link" style={{ all: 'unset', display: 'block', width: '100%', padding: '8px 10px', cursor: 'pointer', boxSizing: 'border-box' }} onClick={() => setWho({ id: m.id, name: `${m.firstName} ${m.lastName}` })}>{m.firstName} {m.lastName} <span className="dim" style={{ fontSize: 11 }}>{m.employeeCode}</span></button></li>)}
              </ul>}
              {q && !who && !found.isFetching && matches.length === 0 && <span className="dim" style={{ fontSize: 12 }}>Nobody found</span>}
            </div>
            <div className="field"><label htmlFor="ii-kind">What is it</label>
              <select id="ii-kind" className="input" value={form.inputTypeId} onChange={(e) => setForm({ ...form, inputTypeId: e.target.value })} required><option value="">Choose…</option>{types.map((t: any) => <option key={t.id} value={t.id}>{t.name} ({kind(t).toLowerCase()})</option>)}</select></div>
            <div className="field"><label htmlFor="ii-amt">Amount ({currency})</label><input id="ii-amt" className="input" type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required /></div>
            <div className="field"><label htmlFor="ii-desc">Note (optional)</label><input id="ii-desc" className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
            <div><button type="submit" className="btn btn-primary" disabled={add.isPending || !who}>Add item</button></div>
          </div>
        </form>
      )}
      {error && <div role="alert" className="pill danger" style={{ whiteSpace: 'normal', textTransform: 'none', display: 'block', padding: '10px 14px' }}>{error}</div>}
      <section className="card" style={{ padding: '6px 10px', overflowX: 'auto' }}>
        {inputs.length === 0 ? <p className="dim" style={{ padding: 18, fontSize: 13 }}>No extra items for this run. Bonuses, allowances and deductions you add here are included when you calculate pay.</p> : (
          <table className="tbl" style={{ minWidth: 640 }}>
            <thead><tr><th>Person</th><th>What</th><th className="num">Amount</th><th>Note</th><th>Status</th><th /></tr></thead>
            <tbody>
              {inputs.map((i: any) => {
                const mine = i.addedBy === user?.id
                const blocked = mine && !selfOk
                return (
                  <tr key={i.id}>
                    <td><strong>{i.employee?.name ?? 'Unknown person'}</strong> <span className="dim" style={{ fontSize: 11 }}>{i.employee?.code}</span></td>
                    <td>{i.inputType?.name}<div className="dim" style={{ fontSize: 11 }}>{kind(i.inputType)}</div></td>
                    <td className="num">{i.inputType?.category === 'deductions' ? '−' : '+'}{money(i.amount, currency)}</td>
                    <td className="dim">{i.description || '—'}</td>
                    <td><span className={`pill ${i.approvedBy ? 'ok' : 'warn'}`}>{i.approvedBy ? 'Approved' : 'Waiting for approval'}</span></td>
                    <td style={{ textAlign: 'right' }}>{!i.approvedBy && editable && canAdd && <button className="btn btn-ghost btn-sm" disabled={blocked || approve.isPending} title={blocked ? 'A different Payroll admin must approve this' : ''} onClick={() => doApprove(i.id)}>Approve</button>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}
