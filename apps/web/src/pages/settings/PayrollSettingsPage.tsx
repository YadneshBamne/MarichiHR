import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import PageHeader from '../../components/ui/PageHeader'
import Modal from '../../components/ui/Modal'
import { useToast } from '../../components/ui/Toast'
import { useAuth } from '../../contexts/AuthContext'
import { usePayrollSettings } from '../../lib/hooks/usePayroll'
import Switch from '../../components/ui/Switch'

const errMsg = (e: any) => e?.response?.data?.message || 'Something went wrong'
interface Tpl { title: string; accent: string; headerNote: string; footerNote: string; showLogo: boolean; showEmployerContributions: boolean; showDays: boolean }
const COLOURS = ['#534AB7', '#0a7a4b', '#1d5fd1', '#b4531a', '#252523']

// Settings > Payroll: how many people approve a run, how big a pay change is flagged, and the payslip layout
export default function PayrollSettingsPage() {
  const toast = useToast()
  const qc = useQueryClient()
  const { hasRole } = useAuth()
  const s = usePayrollSettings()
  const [limit, setLimit] = useState('')
  const [rise, setRise] = useState('')
  const [ask, setAsk] = useState<null | 'one' | 'two'>(null)
  useEffect(() => { if (s.data) { setLimit(String(s.data.changeLimitPct)); setRise(String(s.data.signoffPct ?? 25)) } }, [s.data])
  const put = useMutation({ mutationFn: async (b: object) => (await api.put('/payroll/settings', b)).data.data, onSuccess: () => { toast('Saved'); qc.invalidateQueries({ queryKey: ['payroll-settings'] }) }, onError: (e) => toast(errMsg(e), 'error') })
  const canLimit = hasRole('payroll_admin') || hasRole('system_admin')
  const d = s.data
  return (
    <div>
      <PageHeader title="Payroll settings" sub="How your company runs payroll, and how a payslip looks." />
      <div style={{ display: 'grid', gap: 'var(--gap)' }}>
        {d && (
          <section className="card" style={{ padding: 20, display: 'grid', gap: 12 }}>
            <div><h2 style={{ fontSize: 18 }}>Who approves a payroll run</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>Two approvers is the usual rule for payroll: one person checks and approves, a different person gives the second approval, so no one can pay out alone. A small company may prefer one.</p></div>
            {(['two', 'one'] as const).map((v) => (
              <label key={v} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '8px 0', cursor: d.canChangeApprovals ? 'pointer' : 'default' }}>
                <input type="radio" name="approvals" checked={d.approvals === v} disabled={!d.canChangeApprovals || put.isPending} onChange={() => setAsk(v)} style={{ marginTop: 4 }} />
                <span><strong>{v === 'two' ? 'Two different Payroll admins (recommended)' : 'One Payroll admin'}</strong><br /><span className="dim" style={{ fontSize: 13 }}>{v === 'two' ? 'One gives the first approval and a different one the second. Extra items such as bonuses are also approved by someone other than the person who added them.' : 'One approval is enough, and the same person can approve their own extra items. Everything is still recorded.'}</span></span>
              </label>
            ))}
            <p className="dim" style={{ fontSize: 12, margin: 0 }}>{d.payrollAdmins} Payroll admin{d.payrollAdmins === 1 ? '' : 's'} today. {d.canChangeApprovals ? 'You can change this when no payroll run is in progress.' : 'Only a System admin can change this.'}</p>
          </section>
        )}
        {d && (
          <section className="card" style={{ padding: 20, display: 'flex', gap: 14, alignItems: 'end', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 260 }}><h2 style={{ fontSize: 18 }}>When to flag a change in pay</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>A payslip is marked "pay changed a lot" when someone's net pay moves by more than this share compared with last month.</p></div>
            <div className="field"><label htmlFor="ps-limit">More than (%)</label><input id="ps-limit" className="input" type="number" min={1} max={100} value={limit} disabled={!canLimit} onChange={(e) => setLimit(e.target.value)} style={{ width: 110 }} /></div>
            <button className="btn btn-primary" disabled={!canLimit || put.isPending || Number(limit) === d.changeLimitPct || !(Number(limit) >= 1 && Number(limit) <= 100)} onClick={() => put.mutate({ changeLimitPct: Number(limit) })}>Save</button>
          </section>
        )}
        {d && (
          <section className="card" style={{ padding: 20, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <h2 style={{ fontSize: 18 }}>Stop Finalise when someone would not be paid by bank</h2>
              <p className="dim" style={{ fontSize: 13, marginTop: 2 }}>If this is on, a payroll cannot be finalised while anyone has no bank details, or bank details nobody has checked yet. You see who, fix it, then finalise. If it is off, you get a warning only. Switch it on once your bank details are all in.</p>
            </div>
            <Switch on={d.blockFinalise} label="Stop Finalise when someone would not be paid by bank" disabled={!canLimit || put.isPending} onChange={(v) => put.mutate({ blockFinalise: v })} />
          </section>
        )}
        {d && (
          <section className="card" style={{ padding: 20, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 260 }}><h2 style={{ fontSize: 18 }}>Big pay rises need a System admin</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>A salary revision that raises someone's pay by more than this must be signed off by a System admin before a Payroll admin can approve it. Put 0 to switch this off. Only a System admin can change it.</p></div>
            <div className="field"><label htmlFor="ps-rise">More than (%)</label><input id="ps-rise" className="input" type="number" min={0} max={1000} value={rise} disabled={!hasRole('system_admin')} onChange={(e) => setRise(e.target.value)} style={{ width: 110 }} /></div>
            <button className="btn btn-primary" disabled={!hasRole('system_admin') || put.isPending || Number(rise) === (d.signoffPct ?? 25) || !(Number(rise) >= 0 && Number(rise) <= 1000)} onClick={() => put.mutate({ signoffPct: Number(rise) })}>Save</button>
          </section>
        )}
        <CompanyNumbers />
        <PayslipLayout />
      </div>
      <Modal open={!!ask} onClose={() => setAsk(null)} title={ask === 'one' ? 'Use one approver?' : 'Use two approvers?'} width={460}>
        <p className="dim" style={{ fontSize: 14, marginTop: 0 }}>{ask === 'one' ? 'From now on one Payroll admin can approve and finalise a run alone. This weakens the check on payroll, so only choose it if your company really wants that.' : 'From now on every run needs two different Payroll admins. Make sure your company has at least two.'}</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={() => setAsk(null)}>Cancel</button>
          <button className="btn btn-primary" onClick={() => { put.mutate({ approvals: ask }); setAsk(null) }}>Yes, change it</button>
        </div>
      </Modal>
    </div>
  )
}

function PayslipLayout() {
  const toast = useToast()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['payslip-template'], queryFn: async () => (await api.get('/payroll/payslip-template')).data.data as Tpl })
  const [t, setT] = useState<Tpl | null>(null)
  const [html, setHtml] = useState('')
  useEffect(() => { if (q.data) setT(q.data) }, [q.data])
  useEffect(() => {
    if (!t) return
    const h = setTimeout(() => { api.post('/payroll/payslip-template/preview', t).then((r) => setHtml(r.data.data.html)).catch(() => null) }, 400)
    return () => clearTimeout(h)
  }, [t])
  const save = useMutation({ mutationFn: async () => (await api.put('/payroll/payslip-template', t)).data.data, onSuccess: () => { toast('Payslip layout saved'); qc.invalidateQueries({ queryKey: ['payslip-template'] }) }, onError: (e) => toast(errMsg(e), 'error') })
  if (!t || !q.data) return <div className="skeleton" style={{ height: 260, borderRadius: 22 }} />
  const dirty = JSON.stringify(t) !== JSON.stringify(q.data)
  const up = (p: Partial<Tpl>) => setT({ ...t, ...p })
  const tick = (k: 'showLogo' | 'showEmployerContributions' | 'showDays', label: string) => <label key={k} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14 }}><input type="checkbox" checked={t[k]} onChange={(e) => up({ [k]: e.target.checked } as Partial<Tpl>)} />{label}</label>
  return (
    <section className="card" style={{ padding: 20, display: 'grid', gap: 14 }}>
      <div><h2 style={{ fontSize: 18 }}>Payslip layout</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>Choose how your payslips look. The preview uses made-up pay. It applies to every payslip PDF from now on, including past runs.</p></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 20, alignItems: 'start' }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="field"><label htmlFor="pt-title">Title on the payslip</label><input id="pt-title" className="input" maxLength={40} value={t.title} onChange={(e) => up({ title: e.target.value })} /></div>
          <div className="field"><label>Colour</label><div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {COLOURS.map((c) => <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={t.accent.toLowerCase() === c.toLowerCase()} onClick={() => up({ accent: c })} style={{ width: 30, height: 30, borderRadius: '50%', background: c, border: t.accent.toLowerCase() === c.toLowerCase() ? '3px solid var(--honey)' : '2px solid var(--line)', cursor: 'pointer' }} />)}
            <input type="color" aria-label="Pick another colour" value={t.accent} onChange={(e) => up({ accent: e.target.value })} style={{ width: 36, height: 30, border: 0, background: 'none' }} />
          </div></div>
          <div className="field"><label htmlFor="pt-head">A line under the company name (optional)</label><input id="pt-head" className="input" maxLength={200} value={t.headerNote} onChange={(e) => up({ headerNote: e.target.value })} placeholder="For example: Confidential" /></div>
          <div className="field"><label htmlFor="pt-foot">A note at the bottom (optional)</label><textarea id="pt-foot" className="input" rows={3} maxLength={300} value={t.footerNote} onChange={(e) => up({ footerNote: e.target.value })} placeholder="For example: Questions about your pay? Ask HR." /></div>
          {tick('showLogo', 'Show the company logo')}
          {tick('showDays', 'Show days worked and unpaid leave days')}
          {tick('showEmployerContributions', 'Show what the company pays in on the person’s behalf')}
          <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save layout'}</button>{dirty && <button className="btn btn-ghost" onClick={() => setT(q.data!)}>Undo</button>}</div>
        </div>
        <iframe title="Payslip preview" srcDoc={html} sandbox="" style={{ width: '100%', height: 560, border: '1px solid var(--line)', borderRadius: 14, background: '#fff' }} />
      </div>
    </section>
  )
}

// The company's own registration numbers with the authorities (printed on the statutory returns)
const NUMBER_FIELDS: [string, string][] = [['tpin', 'ZRA TPIN'], ['napsa', 'NAPSA employer number'], ['nhima', 'NHIMA employer number'], ['wcfcb', 'WCFCB number (if you have one)']]
function CompanyNumbers() {
  const toast = useToast()
  const qc = useQueryClient()
  const { hasRole } = useAuth()
  const q = useQuery({ queryKey: ['employer-numbers'], retry: false, queryFn: async () => (await api.get('/tax/statutory/employer-numbers')).data.data as Record<string, string> })
  const [v, setV] = useState<Record<string, string>>({})
  useEffect(() => { if (q.data) setV(q.data) }, [q.data])
  const save = useMutation({ mutationFn: async () => api.put('/tax/statutory/employer-numbers', Object.fromEntries(Object.entries(v).filter(([, x]) => x?.trim()).map(([k, x]) => [k, x.trim()]))), onSuccess: () => { toast('Saved'); qc.invalidateQueries({ queryKey: ['employer-numbers'] }); qc.invalidateQueries({ queryKey: ['payroll-precheck'] }) }, onError: (e: any) => toast(errMsg(e), 'error') })
  if (!q.data && !q.isError) return null
  if (q.isError) return null
  const can = hasRole('payroll_admin')
  return (
    <section className="card" style={{ padding: 20, display: 'grid', gap: 12 }}>
      <div><h2 style={{ fontSize: 18 }}>Your company's numbers</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>The numbers the tax and pension authorities gave your company. They are printed on the NAPSA, NHIMA and ZRA returns, and the payroll checklist reminds you if they are missing.</p></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        {NUMBER_FIELDS.map(([k, label]) => <div key={k} className="field"><label htmlFor={'cn-' + k}>{label}</label><input id={'cn-' + k} className="input" maxLength={30} value={v[k] ?? ''} disabled={!can} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>)}
      </div>
      {can ? <div><button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button></div> : <span className="dim" style={{ fontSize: 12 }}>Only a Payroll admin can change these.</span>}
    </section>
  )
}
