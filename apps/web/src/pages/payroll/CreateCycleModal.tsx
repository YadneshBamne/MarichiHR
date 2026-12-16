import { useState } from 'react'
import Modal from '../../components/ui/Modal'
import { useCreateCycle, useCycles } from '../../lib/hooks/usePayroll'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'

const thisMonth = () => new Date().toISOString().slice(0, 7)
// "2026-12" to its first and last day
function monthRange(m: string) {
  const [y, mo] = m.split('-').map(Number)
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return { start: `${m}-01`, end: `${m}-${String(last).padStart(2, '0')}` }
}
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export default function CreateCycleModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const create = useCreateCycle()
  const qc = useQueryClient()
  const [month, setMonth] = useState(thisMonth())
  const [custom, setCustom] = useState(false)
  const [start, setStart] = useState(monthRange(thisMonth()).start)
  const [end, setEnd] = useState(monthRange(thisMonth()).end)
  const [error, setError] = useState('')
  const [offCycle, setOffCycle] = useState(false)
  const [entityId, setEntityId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [newGroup, setNewGroup] = useState<null | { name: string; frequency: string }>(null)
  const [reason, setReason] = useState('')
  const [corrects, setCorrects] = useState('')
  const { data: groups = [] } = useQuery({ queryKey: ['pay-groups'], queryFn: async () => (await api.get('/payroll/pay-groups')).data.data as { id: string; name: string; frequency: string; active: boolean; people: number }[] })
  const { data: entities = [] } = useQuery({ queryKey: ['legal-entities'], queryFn: async () => (await api.get('/company/entities')).data.data as { id: string; name: string; currency: string; active: boolean }[] })
  const { data: cycles = [] } = useCycles(offCycle)
  const paid = (cycles as any[]).filter((c) => c.status === 'disbursed' && !c.offCycle)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('')
    const range = custom ? { start, end } : monthRange(month)
    try {
      const cycle = await create.mutateAsync({ payPeriodStart: range.start, payPeriodEnd: range.end, ...(entityId && { legalEntityId: entityId }), ...(groupId && { payGroupId: groupId }), ...(offCycle && { offCycle: true, reason: reason.trim(), ...(corrects && { correctsCycleId: corrects }) }) } as any)
      onClose(); onCreated(cycle.id)
    } catch (err: any) { setError(err?.response?.data?.message || 'Could not start the run') }
  }
  const addGroup = async () => {
    if (!newGroup?.name.trim()) return
    try { const g = (await api.post('/payroll/pay-groups', { name: newGroup.name.trim(), frequency: newGroup.frequency })).data.data; setGroupId(g.id); setNewGroup(null); qc.invalidateQueries({ queryKey: ['pay-groups'] }) } catch (err: any) { setError(err?.response?.data?.message || 'Could not add the group') }
  }

  return (
    <Modal open={open} onClose={onClose} title="Start a payroll run" width={480}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
        {!custom ? (
          <div className="field"><label htmlFor="pc-month">Which month are you paying?</label><input id="pc-month" className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} required /><span className="dim" style={{ fontSize: 12 }}>This run pays {monthName(month || thisMonth())}.</span></div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field"><label htmlFor="pc-start">First day</label><input id="pc-start" className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} required /></div>
            <div className="field"><label htmlFor="pc-end">Last day</label><input id="pc-end" className="input" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} required /></div>
          </div>
        )}
        <button type="button" className="link" style={{ justifySelf: 'start', fontSize: 13 }} onClick={() => setCustom(!custom)}>{custom ? 'Pick a month instead' : 'Use other dates (for example a weekly or part-month run)'}</button>
        {groups.some((x) => x.active) && <div className="field"><label htmlFor="pc-group">Who is in this run</label><select id="pc-group" className="input" value={groupId} onChange={(e) => setGroupId(e.target.value)}><option value="">Everyone</option>{groups.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.frequency.replace('_', '-')}, {x.people} people)</option>)}</select></div>}
        {newGroup ? (
          <div className="card" style={{ padding: 14, display: 'grid', gap: 10 }}>
            <div className="field"><label htmlFor="pg-name">Name of the group</label><input id="pg-name" className="input" placeholder="For example: Weekly casual workers" value={newGroup.name} onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })} /></div>
            <div className="field"><label htmlFor="pg-freq">How often are they paid?</label><select id="pg-freq" className="input" value={newGroup.frequency} onChange={(e) => setNewGroup({ ...newGroup, frequency: e.target.value })}><option value="monthly">Every month</option><option value="bi_weekly">Every two weeks</option><option value="weekly">Every week</option></select></div>
            <div style={{ display: 'flex', gap: 8 }}><button type="button" className="btn btn-primary btn-sm" disabled={!newGroup.name.trim()} onClick={addGroup}>Add group</button><button type="button" className="btn btn-ghost btn-sm" onClick={() => setNewGroup(null)}>Cancel</button></div>
          </div>
        ) : <button type="button" className="link" style={{ justifySelf: 'start', fontSize: 13 }} onClick={() => setNewGroup({ name: '', frequency: 'monthly' })}>+ Make a group of people paid on their own schedule</button>}
        {entities.some((x) => x.active) && <div className="field"><label htmlFor="pc-entity">Which company pays them</label><select id="pc-entity" className="input" value={entityId} onChange={(e) => setEntityId(e.target.value)}><option value="">All of them</option>{entities.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.currency})</option>)}</select></div>}
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}><input type="checkbox" checked={offCycle} onChange={(e) => setOffCycle(e.target.checked)} style={{ marginTop: 3 }} /> <span><strong>This is an extra payment, not the monthly pay.</strong> It pays only the items you add to it (a bonus, arrears or a correction). No salary is calculated.</span></label>
        {offCycle && <>
          <div className="field"><label htmlFor="pc-why">What is it for?</label><input id="pc-why" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="For example: Correction to October, missed overtime" required /></div>
          <div className="field"><label htmlFor="pc-corr">Does it correct a month you already paid? (optional)</label><select id="pc-corr" className="input" value={corrects} onChange={(e) => setCorrects(e.target.value)}><option value="">No</option>{paid.map((c: any) => <option key={c.id} value={c.id}>{monthName(String(c.payPeriodStart).slice(0, 7))}</option>)}</select></div>
        </>}
        {error && <div role="alert" className="pill danger" style={{ whiteSpace: 'normal', textTransform: 'none', display: 'block', padding: '10px 14px' }}>{error}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={create.isPending || (offCycle && reason.trim().length < 3)}>{create.isPending ? 'Starting…' : 'Start the run'}</button>
        </div>
      </form>
    </Modal>
  )
}
