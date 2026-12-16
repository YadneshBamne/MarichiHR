import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import Modal from '../../components/ui/Modal'
import { SearchField } from '../../components/ui/PageHeader'
import { usePeople } from '../../lib/hooks/usePayroll'
import { money0 } from '../../lib/payrollWords'

const FLAG: Record<string, string> = { net_change_over_threshold: 'Pay changed a lot', negative_net: 'Pay below zero', zero_gross: 'Nothing to pay', no_bank_details: 'No bank details', bank_unverified: 'Bank not checked', tax_over_45_percent: 'High tax', lwp_days: 'Unpaid leave', manual_input: 'Extra item', new_in_cycle: 'New this month' }
const QUIET = ['manual_input', 'new_in_cycle', 'lwp_days']

// Everyone in the run: 20 a page, search, department, "needs a look" and "held" filters
export default function PeopleTable({ cycleId, canAct, onError }: { cycleId: string; canAct: boolean; onError: (m: string) => void }) {
  const qc = useQueryClient()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'all' | 'check' | 'held'>('all')
  const [dept, setDept] = useState('')
  const [hold, setHold] = useState<null | { id: string; name: string }>(null)
  const [reason, setReason] = useState('')
  useEffect(() => { const t = setTimeout(() => { setQ(search); setPage(1) }, 300); return () => clearTimeout(t) }, [search])
  const { data, isFetching } = usePeople(cycleId, { page, search: q, filter, orgUnitId: dept })
  const refresh = () => qc.invalidateQueries({ queryKey: ['payroll-people', cycleId] })
  const toggleHold = async (id: string, held: boolean, why?: string) => {
    try { await api.post(`/payroll/payslips/${id}/withhold`, { withheld: !held, ...(why && { reason: why }) }); refresh() } catch (e: any) { onError(e?.response?.data?.message || 'Could not change it') }
  }
  const chip = (k: typeof filter, label: string) => <button key={k} className={`chip${filter === k ? ' is-on' : ''}`} onClick={() => { setFilter(k); setPage(1) }}>{label}</button>
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <SearchField value={search} onChange={setSearch} placeholder="Search by name or code" />
        {(data?.departments.length ?? 0) > 1 && <select className="input" aria-label="Department" value={dept} onChange={(e) => { setDept(e.target.value); setPage(1) }} style={{ width: 190 }}><option value="">All departments</option>{data!.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        <div className="chips">{chip('all', 'Everyone')}{chip('check', 'Needs a look')}{chip('held', 'Held back')}</div>
        {isFetching && <span className="dim" style={{ fontSize: 12 }}>Loading…</span>}
      </div>
      <section className="card" style={{ padding: '6px 10px', overflowX: 'auto' }}>
        {data && data.items.length === 0 ? <p className="dim" style={{ padding: 18, fontSize: 13 }}>{filter === 'all' && !q ? 'No payslips yet.' : 'Nobody matches.'}</p> : (
          <table className="tbl" style={{ minWidth: 760 }}>
            <thead><tr><th>Person</th><th>Days paid</th><th className="num">Gross pay</th><th className="num">Deductions</th><th className="num">Net pay</th><th>Notes</th><th /></tr></thead>
            <tbody>
              {data?.items.map((p) => (
                <tr key={p.id}>
                  <td><Link to={`/payroll/payslips/${p.id}`} style={{ color: 'inherit' }}><strong>{p.name}</strong> <span className="dim" style={{ fontSize: 11 }}>{p.code}</span></Link></td>
                  <td>{p.paidDays} of {p.workingDays}{p.unpaidLeaveDays > 0 && <span className="dim" style={{ fontSize: 11 }}> ({p.unpaidLeaveDays} unpaid)</span>}</td>
                  <td className="num" style={{ whiteSpace: "nowrap" }}>{money0(p.gross, p.currency)}</td><td className="num" style={{ whiteSpace: "nowrap" }}>{money0(p.deductions, p.currency)}</td><td className="num" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{money0(p.net, p.currency)}</td>
                  <td><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{p.held && <span className="pill warn" title={p.heldReason ?? ''}>Held back</span>}{p.flags.filter((f: string) => FLAG[f] && (filter === 'check' || !QUIET.includes(f))).map((f: string) => <span key={f} className="pill mute">{FLAG[f]}</span>)}</div></td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{canAct && <button className="btn btn-ghost btn-sm" onClick={() => (p.held ? toggleHold(p.id, true) : (setReason(''), setHold({ id: p.id, name: p.name })))}>{p.held ? 'Release' : 'Hold back'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {data && data.pages > 1 && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'flex-end' }}>
          <span className="dim" style={{ fontSize: 13 }}>Page {data.page} of {data.pages} · {data.total} people</span>
          <button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="btn btn-ghost btn-sm" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
      <Modal open={!!hold} onClose={() => setHold(null)} title={`Hold back ${hold?.name ?? ''}'s payslip?`} width={440}>
        <p className="dim" style={{ fontSize: 13, marginTop: 0 }}>They will not see this payslip until you release it. Say why, so the next person knows.</p>
        <div className="field"><label htmlFor="hold-why">Reason</label><input id="hold-why" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: waiting for corrected bank details" /></div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={() => setHold(null)}>Cancel</button>
          <button className="btn btn-primary" disabled={reason.trim().length < 3} onClick={() => { const h = hold!; setHold(null); toggleHold(h.id, false, reason.trim()) }}>Hold back</button>
        </div>
      </Modal>
    </div>
  )
}
