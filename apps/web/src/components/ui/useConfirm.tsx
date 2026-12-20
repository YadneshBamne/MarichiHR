import { useState, type ReactNode } from 'react'
import Modal from './Modal'
import ReasonModal from './ReasonModal'

// A proper dialog in place of the browser's confirm() box:
//   const { ask, dialog } = useConfirm()
//   <button onClick={() => ask({ title: 'Archive it?', message: '…', confirm: 'Archive' }, () => archive.mutate(id))}>
//   …{dialog}
export function useConfirm() {
  const [st, setSt] = useState<{ title: string; message: ReactNode; confirm: string; danger?: boolean; run: () => void } | null>(null)
  const ask = (o: { title: string; message: ReactNode; confirm: string; danger?: boolean }, run: () => void) => setSt({ ...o, run })
  const dialog = st ? (
    <Modal open onClose={() => setSt(null)} title={st.title} width={440}>
      <div style={{ display: 'grid', gap: 14 }}>
        <div style={{ fontSize: 14 }}>{st.message}</div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost" onClick={() => setSt(null)}>Cancel</button>
          <button className="btn btn-primary" autoFocus onClick={() => { const r = st.run; setSt(null); r() }}>{st.confirm}</button>
        </div>
      </div>
    </Modal>
  ) : null
  return { ask, dialog }
}

// Same idea for a question that needs a written answer (a reason), in place of prompt():
//   const { askReason, reasonDialog } = useReason()
//   askReason({ title: 'Report this', label: 'Why?', confirm: 'Send report', min: 3 }, (text) => send(text))
export function useReason() {
  const [st, setSt] = useState<{ title: string; label: string; confirm: string; min?: number; optional?: boolean; help?: ReactNode; run: (t: string) => void } | null>(null)
  const askReason = (o: { title: string; label: string; confirm: string; min?: number; optional?: boolean; help?: ReactNode }, run: (t: string) => void) => setSt({ ...o, run })
  const reasonDialog = st ? <ReasonModal title={st.title} label={st.label} help={st.help} min={st.min ?? 3} optional={st.optional} confirmLabel={st.confirm} onClose={() => setSt(null)} onSubmit={(t) => { const r = st.run; setSt(null); r(t) }} /> : null
  return { askReason, reasonDialog }
}
