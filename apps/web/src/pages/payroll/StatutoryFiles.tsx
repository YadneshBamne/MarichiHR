import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import Modal from '../../components/ui/Modal'
import { downloadCsv } from '../../lib/hooks/usePayroll'
import { useToast } from '../../components/ui/Toast'
import { fmtDate } from '../../lib/format'

interface B { due?: string; daysLeft?: number; key: string; authority: string; label: string; verified: boolean; source: string; notes: string[]; problems: string[]; filed: { reference: string; filedOn: string } | null }
const NUMBERS: [string, string][] = [['tpin', 'Tax number (TPIN / PIN)'], ['napsa', 'NAPSA employer number'], ['nhima', 'NHIMA employer number'], ['wcfcb', 'Workers’ compensation number']]
const errMsg = (e: any) => e?.response?.data?.message || 'Something went wrong'

// The files your authorities ask for, built from this run: download, upload on their portal, then record their reference number
export default function StatutoryFiles({ cycleId, canAct }: { cycleId: string; canAct: boolean }) {
  const toast = useToast()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['statutory', cycleId], retry: false, queryFn: async () => (await api.get('/tax/statutory', { params: { cycleId } })).data.data as B[] })
  const nums = useQuery({ queryKey: ['employer-numbers'], retry: false, queryFn: async () => (await api.get('/tax/statutory/employer-numbers')).data.data as Record<string, string> })
  const [filing, setFiling] = useState<B | null>(null)
  const [ref, setRef] = useState('')
  const [editNums, setEditNums] = useState<Record<string, string> | null>(null)
  const filed = useMutation({ mutationFn: async () => api.post(`/tax/statutory/${filing!.key}/filed`, { cycleId, reference: ref.trim() }), onSuccess: () => { toast('Recorded'); setFiling(null); setRef(''); qc.invalidateQueries({ queryKey: ['statutory', cycleId] }) }, onError: (e) => toast(errMsg(e), 'error') })
  const saveNums = useMutation({ mutationFn: async () => api.put('/tax/statutory/employer-numbers', Object.fromEntries(Object.entries(editNums!).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]))), onSuccess: () => { toast('Saved'); setEditNums(null); qc.invalidateQueries({ queryKey: ['employer-numbers'] }); qc.invalidateQueries({ queryKey: ['statutory', cycleId] }) }, onError: (e) => toast(errMsg(e), 'error') })
  if (!list.data?.length) return null
  return (
    <div style={{ display: 'grid', gap: 10, marginTop: 6 }}>
      {list.data.map((b) => (
        <div key={b.key} style={{ display: 'grid', gap: 4, padding: '10px 0', borderTop: '1px solid var(--line)' }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong style={{ flex: 1, minWidth: 200 }}>{b.label}</strong>
            {b.filed ? <span className="pill ok" style={{ textTransform: 'none' }}>Filed {fmtDate(b.filed.filedOn)} · {b.filed.reference}</span> : <span className={'pill ' + (b.daysLeft !== undefined && b.daysLeft < 0 ? 'danger' : b.daysLeft !== undefined && b.daysLeft <= 3 ? 'warn' : 'mute')} style={{ textTransform: 'none' }}>{b.due && b.daysLeft !== undefined ? (b.daysLeft < 0 ? 'Late by ' + -b.daysLeft + ' day' + (b.daysLeft < -1 ? 's' : '') + ' (was due ' + fmtDate(b.due) + ')' : b.daysLeft === 0 ? 'Due today' : b.daysLeft <= 3 ? 'Due in ' + b.daysLeft + ' day' + (b.daysLeft > 1 ? 's' : '') + ' (' + fmtDate(b.due) + ')' : 'Not filed yet · due ' + fmtDate(b.due)) : 'Not filed yet'}</span>}
            <button className="btn btn-ghost btn-sm" onClick={() => downloadCsv(`/tax/statutory/${b.key}/file`, { cycleId }).catch((e) => toast(errMsg(e), 'error'))}>Download file</button>
            {canAct && <button className="btn btn-ghost btn-sm" onClick={() => { setFiling(b); setRef(b.filed?.reference ?? '') }}>{b.filed ? 'Change reference' : 'I filed it'}</button>}
          </div>
          {b.problems.map((p) => <div key={p} className="pill warn" style={{ textTransform: 'none', whiteSpace: 'normal', justifySelf: 'start' }}>{p}</div>)}
          {!b.verified && <div className="dim" style={{ fontSize: 12 }}>{b.notes[0] ?? 'Check the layout against the authority’s current template before the first real upload.'}</div>}
        </div>
      ))}
      {canAct && <button className="link" style={{ justifySelf: 'start', fontSize: 13 }} onClick={() => setEditNums(nums.data ?? {})}>Your registration numbers (printed in the files)</button>}
      <Modal open={!!filing} onClose={() => setFiling(null)} title={`Record that you filed: ${filing?.label ?? ''}`} width={460}>
        <p className="dim" style={{ fontSize: 14, marginTop: 0 }}>Upload the file on the authority’s portal first. Then type the reference number the portal gave you (a receipt or tracking number). A filing is not complete without it.</p>
        <div className="field"><label htmlFor="sf-ref">Reference number</label><input id="sf-ref" className="input" value={ref} onChange={(e) => setRef(e.target.value)} /></div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}><button className="btn btn-ghost" onClick={() => setFiling(null)}>Cancel</button><button className="btn btn-primary" disabled={ref.trim().length < 3 || filed.isPending} onClick={() => filed.mutate()}>Record</button></div>
      </Modal>
      <Modal open={!!editNums} onClose={() => setEditNums(null)} title="Your registration numbers" width={460}>
        <div style={{ display: 'grid', gap: 12 }}>{NUMBERS.map(([k, label]) => <div className="field" key={k}><label htmlFor={`en-${k}`}>{label}</label><input id={`en-${k}`} className="input" value={editNums?.[k] ?? ''} onChange={(e) => setEditNums({ ...editNums!, [k]: e.target.value })} /></div>)}</div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}><button className="btn btn-ghost" onClick={() => setEditNums(null)}>Cancel</button><button className="btn btn-primary" disabled={saveNums.isPending} onClick={() => saveNums.mutate()}>Save</button></div>
      </Modal>
    </div>
  )
}
