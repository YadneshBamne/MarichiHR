import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import Modal from '../../components/ui/Modal'
import { useToast } from '../../components/ui/Toast'
import { MAPPED, current, suggest, toSaved, type ErpAccount, type MappedKey } from '../../lib/accountSuggest'

const errMsg = (e: any) => e?.response?.data?.message || 'Something went wrong'

// "Match your accounts": each payroll line is paired with an account from the company's own chart of accounts, so the journal lands in the right place
export default function AccountMapping({ erpKey, erpName, open, onClose }: { erpKey: string; erpName: string; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const accounts = useQuery({ queryKey: ['erp-accounts', erpKey], enabled: open, retry: false, queryFn: async () => (await api.get(`/connections/${erpKey}/accounts`)).data.data as ErpAccount[] })
  const settings = useQuery({ queryKey: ['accounting-settings'], enabled: open, queryFn: async () => (await api.get('/payroll/accounting/settings')).data.data as { accounts: Record<string, { code: string; name: string }> } })
  const [pick, setPick] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!accounts.data || !settings.data) return
    const start: Record<string, string> = {}
    for (const m of MAPPED) { const a = current(settings.data.accounts?.[m.key], accounts.data); if (a) start[m.key] = a.id }
    setPick(start)
  }, [accounts.data, settings.data])
  const list = accounts.data ?? []
  const byId = new Map(list.map((a) => [a.id, a]))
  const save = useMutation({
    mutationFn: async () => (await api.put('/payroll/accounting/settings', { accounts: Object.fromEntries(Object.entries(pick).filter(([, id]) => byId.has(id)).map(([k, id]) => [k, toSaved(byId.get(id)!)])) })).data.data,
    onSuccess: () => { toast('Accounts matched'); qc.invalidateQueries({ queryKey: ['accounting-settings'] }); onClose() }, onError: (e) => toast(errMsg(e), 'error'),
  })
  const required = MAPPED.filter((m) => !('optional' in m && m.optional))
  const done = required.filter((m) => pick[m.key]).length
  const autoFill = () => { const next = { ...pick }; for (const m of MAPPED) if (!next[m.key]) { const s = suggest(m.key as MappedKey, list); if (s) next[m.key] = s.id }; setPick(next) }
  const label = (a: ErpAccount) => `${a.code ? `${a.code} · ` : ''}${a.name}${a.type ? ` (${a.type})` : ''}`
  return (
    <Modal open={open} onClose={onClose} title={`Match your accounts in ${erpName}`} width={680}>
      <p className="dim" style={{ fontSize: 14, marginTop: 0 }}>Each line of a payroll journal needs one of your own accounts. Choose them once. Nothing is posted until a run is approved.</p>
      {accounts.isLoading || settings.isLoading ? <div className="skeleton" style={{ height: 200, borderRadius: 14 }} /> : accounts.isError ? (
        <div role="alert" className="pill danger" style={{ whiteSpace: 'normal', textTransform: 'none', display: 'block', padding: '10px 14px' }}>Could not read your accounts from {erpName}: {errMsg(accounts.error)}. Try "Sign in again" on the Connections page.</div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className="btn btn-ghost btn-sm" onClick={autoFill}>Fill in the obvious ones</button>
            <span className="dim" style={{ fontSize: 13 }}>{done} of {required.length} matched · {list.length} accounts found</span>
          </div>
          {MAPPED.map((m) => (
            <div className="field" key={m.key}>
              <label htmlFor={`am-${m.key}`}>{m.label}</label>
              <select id={`am-${m.key}`} className="input" value={pick[m.key] ?? ''} onChange={(e) => setPick({ ...pick, [m.key]: e.target.value })}>
                <option value="">{'optional' in m && m.optional ? 'Not used' : 'Choose an account…'}</option>
                {list.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </select>
              <span className="dim" style={{ fontSize: 12 }}>{m.hint}</span>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={save.isPending || done < required.length || !accounts.data} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  )
}
