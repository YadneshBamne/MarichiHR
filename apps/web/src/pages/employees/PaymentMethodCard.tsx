import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import Badge from '../../components/ui/Badge'
import Modal from '../../components/ui/Modal'
import { useAuth } from '../../contexts/AuthContext'
import api from '../../lib/api'

const NETWORKS: Record<string, string> = { mtn: 'MTN MoMo', airtel: 'Airtel Money', zamtel: 'Zamtel Kwacha', other: 'Other mobile money' }
const METHODS: Record<string, string> = { bank: 'Bank account', mobile_money: 'Mobile money', cash: 'Cash' }

// How one person is paid. Bank people use the Bank details card below; mobile money people get a network and number that a second Payroll admin checks.
export default function PaymentMethodCard({ employee }: { employee: any }) {
  const { hasRole } = useAuth()
  const qc = useQueryClient()
  const canEdit = hasRole('hr_admin') || hasRole('system_admin')
  const canVerify = hasRole('payroll_admin')
  const method: string = employee.payMethod === 'mobile_money' ? 'mobile_money' : employee.payMethod === 'cash' ? 'cash' : 'bank'
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ method, network: employee.momoNetwork || 'mtn', number: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['employee', employee.id] })
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setBusy(true)
    try {
      await api.patch(`/employees/${employee.id}/payment`, form.method === 'mobile_money' ? { method: form.method, network: form.network, number: form.number } : { method: form.method })
      await refresh(); setEditing(false)
    } catch (err: any) { setError(err?.response?.data?.message || 'Could not save') } finally { setBusy(false) }
  }
  const verify = async () => {
    setError(''); setBusy(true)
    try { await api.post(`/employees/${employee.id}/payment/verify`, { checkedAgainst: 'Mobile money confirmation' }); await refresh() } catch (err: any) { setError(err?.response?.data?.message || 'Could not check') } finally { setBusy(false) }
  }
  const momoSet = !!employee.momoNetwork && !!employee.momoLast4
  return (
    <div style={{ gridColumn: '1 / -1', marginTop: 16 }}>
      <div className="dim" style={{ fontSize: 11, fontWeight: 500, marginBottom: 8 }}>How this person is paid</div>
      <div className="well" style={{ padding: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 500 }}>{METHODS[method]}</div>
            {method === 'mobile_money' && (momoSet
              ? <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>{NETWORKS[employee.momoNetwork] ?? employee.momoNetwork} •••• {employee.momoLast4}</div>
              : <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>No number yet.</div>)}
            {method === 'cash' && <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>No bank or mobile money details needed.</div>}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {method === 'mobile_money' && momoSet && <Badge label={employee.momoVerified ? 'Checked' : 'Not checked'} variant={employee.momoVerified ? 'approved' : 'pending'} />}
            {method === 'mobile_money' && momoSet && !employee.momoVerified && canVerify && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={verify}>Mark as checked</button>}
            {canEdit && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setError(''); setForm({ method, network: employee.momoNetwork || 'mtn', number: '' }); setEditing(true) }}>Change</button>}
          </div>
        </div>
        {error && !editing && <div role="alert" style={{ marginTop: 10, background: 'var(--danger-bg)', color: 'var(--danger)', borderRadius: 12, padding: '8px 10px', fontSize: 12 }}>{error}</div>}
        {method === 'mobile_money' && momoSet && !employee.momoVerified && <div className="dim" style={{ marginTop: 8, fontSize: 12 }}>A different Payroll admin from the one who entered the number checks it before it goes on the mobile money list.</div>}
      </div>
      {canEdit && (
        <Modal open={editing} onClose={() => setEditing(false)} title="How this person is paid" width={440}>
          <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label className="field"><span>Payment method</span>
              <select className="input" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </label>
            {form.method === 'mobile_money' && (<>
              <label className="field"><span>Network</span>
                <select className="input" value={form.network} onChange={(e) => setForm({ ...form, network: e.target.value })}>{Object.entries(NETWORKS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </label>
              <label className="field"><span>Mobile number</span><input className="input" inputMode="tel" autoComplete="off" placeholder={momoSet ? 'Enter the full number to replace' : 'e.g. 0971234567'} value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} required /></label>
              <div className="dim" style={{ fontSize: 12 }}>The number is write-only and is never shown again in full. Saving resets the check.</div>
            </>)}
            {form.method === 'bank' && <div className="dim" style={{ fontSize: 12 }}>Bank details are filled in on the Bank details card.</div>}
            {error && <div role="alert" style={{ background: 'var(--danger-bg)', color: 'var(--danger)', borderRadius: 12, padding: '10px 12px', fontSize: 13 }}>{error}</div>}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
