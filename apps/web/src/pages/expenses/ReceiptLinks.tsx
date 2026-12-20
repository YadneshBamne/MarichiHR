import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import { uploadReceipt } from '../../lib/hooks/useExpenses'

// "Receipts" on a claim: open the photos and PDFs, and (for the person who claimed, while it is still being approved) add more.
export default function ReceiptLinks({ claimId, canAdd }: { claimId: string; canAdd?: boolean }) {
  const qc = useQueryClient()
  const [list, setList] = useState<any[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = async () => { try { setList((await api.get(`/expenses/claims/${claimId}/receipts`)).data.data) } catch { setError('Could not load the receipts') } }
  const open = async (r: any) => { try { window.open((await api.get(`/expenses/claims/${claimId}/receipts/${r.id}`)).data.data.url, '_blank', 'noopener') } catch { setError('Could not open that file') } }
  const add = async (f?: File) => {
    if (!f) return
    setBusy(true); setError('')
    try { await uploadReceipt(claimId, f); await load(); qc.invalidateQueries({ queryKey: ['expenses'] }) } catch (e: any) { setError(e?.response?.data?.message || 'Could not add the receipt') }
    setBusy(false)
  }
  return (
    <div style={{ marginTop: 4, fontSize: 12 }}>
      {list === null ? <button className="link" onClick={load}>Receipts</button> : (
        <div style={{ display: 'grid', gap: 3 }}>
          {list.length === 0 && <span style={{ color: 'var(--faint)' }}>No receipt attached</span>}
          {list.map((r) => <button key={r.id} className="link" style={{ textAlign: 'left' }} onClick={() => open(r)}>{r.name}</button>)}
          {canAdd && list.length < 5 && (
            <label className="link" style={{ cursor: 'pointer' }}>{busy ? 'Adding…' : '+ Add a photo or PDF'}
              <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden disabled={busy} onChange={(e) => { add(e.target.files?.[0]); e.target.value = '' }} />
            </label>
          )}
        </div>
      )}
      {error && <div style={{ color: 'var(--danger)' }}>{error}</div>}
    </div>
  )
}
