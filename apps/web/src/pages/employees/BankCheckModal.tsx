import { useState } from 'react'
import Modal from '../../components/ui/Modal'

export const BANK_CHECKS: [string, string][] = [
  ['bank_letter', 'A letter from the bank'],
  ['statement', 'A bank statement'],
  ['cheque', 'A cancelled cheque'],
  ['bank_confirmation', 'The bank confirmed the name and number'],
  ['other', 'Something else (say what in the note)'],
]
export const bankCheckLabel = (k?: string | null) => BANK_CHECKS.find(([v]) => v === k)?.[1] ?? null

// Asked when someone checks bank details: what did you compare them with? (and, for one person, a photo or PDF of it)
export default function BankCheckModal({ open, onClose, title, intro, withFile, busy, error, onConfirm }: {
  open: boolean; onClose: () => void; title: string; intro: string; withFile?: boolean; busy?: boolean; error?: string
  onConfirm: (v: { checkedAgainst: string; note?: string; file?: File }) => void
}) {
  const [against, setAgainst] = useState('')
  const [note, setNote] = useState('')
  const [file, setFile] = useState<File | undefined>()
  const [sure, setSure] = useState(false)
  const ok = !!against && sure && (against !== 'other' || note.trim().length >= 3)
  return (
    <Modal open={open} onClose={onClose} title={title} width={480}>
      <div style={{ display: 'grid', gap: 12 }}>
        <p className="dim" style={{ margin: 0, fontSize: 13 }}>{intro}</p>
        <label className="field"><span>What did you compare the details with?</span>
          <select className="input" value={against} onChange={(e) => setAgainst(e.target.value)}>
            <option value="">Choose…</option>
            {BANK_CHECKS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        {withFile && (
          <label className="field"><span>Photo or PDF of it (recommended)</span>
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0])} />
            <small className="dim">Only Payroll and Compliance can open it. Up to 5 MB.</small>
          </label>
        )}
        <label className="field"><span>Note (optional{against === 'other' ? ', needed for "something else"' : ''})</span><input className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <label style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'flex-start' }}><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} style={{ marginTop: 3 }} /><span>I checked that the name, the bank and the account number match.</span></label>
        {error && <div role="alert" style={{ background: 'var(--danger-bg)', color: 'var(--danger)', borderRadius: 12, padding: '8px 10px', fontSize: 12 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!ok || busy} onClick={() => onConfirm({ checkedAgainst: against, note: note.trim() || undefined, file })}>{busy ? 'Saving…' : 'Mark as checked'}</button>
        </div>
      </div>
    </Modal>
  )
}
