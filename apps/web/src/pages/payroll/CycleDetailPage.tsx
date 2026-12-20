import { useEffect, useState } from 'react'
import { Link, useParams, useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import { useCycle, useCycleAction, usePrecheck, useReview } from '../../lib/hooks/usePayroll'
import { useVerifyAllBanks } from '../../lib/hooks/useEmployees'
import BankCheckModal from '../employees/BankCheckModal'
import { useAuth } from '../../contexts/AuthContext'
import Modal from '../../components/ui/Modal'
import Icon from '../../components/ui/Icon'
import BankFileModal from './BankFileModal'
import AccountingExportModal from './AccountingExportModal'
import InputsPanel from './InputsPanel'
import NeedsLook from './NeedsLook'
import StatutoryFiles from './StatutoryFiles'
import PeopleTable from './PeopleTable'
import { fmtPeriod, fmtDate } from '../../lib/format'
import { statusWord, statusTone, stepsFor, stepIndex, money0 } from '../../lib/payrollWords'
import { AdjustmentsModal } from '../attendance/AttendanceExtras'

type Tab = 'look' | 'everyone' | 'inputs'
type Confirm = { action: string; title: string; body: string; button: string }
const errOf = (e: any) => e?.response?.data?.message || 'That did not work. Please try again.'

export default function CycleDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { user, hasRole } = useAuth()
  const canAct = hasRole('payroll_admin')
  const action = useCycleAction(id!)
  const { data: cycle, isLoading } = useCycle(id!, action.isPending)
  const hasSlips = (cycle?._count?.payslips ?? 0) > 0
  const afterRun = !!cycle && !['draft', 'processing'].includes(cycle.status)
  const review = useReview(id!, afterRun || (cycle?.status === 'draft' && hasSlips))
  const precheck = usePrecheck(id!, !!cycle && ['draft', 'approved'].includes(cycle.status))
  const [tab, setTab] = useState<Tab>('everyone')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [ticked, setTicked] = useState(false)
  const [showBank, setShowBank] = useState(false)
  const [showAcc, setShowAcc] = useState(false)
  const [showAdj, setShowAdj] = useState(false)
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10))
  const [payNote, setPayNote] = useState('')
  const [payAmount, setPayAmount] = useState('')
  const status = cycle?.status
  useEffect(() => { if (status === 'review') setTab('look') }, [status])
  useEffect(() => { setTicked(false) }, [status, cycle?.runReport?.at])
  const markPaid = useMutation({
    mutationFn: async () => (await api.post(`/payroll/cycles/${id}/mark-paid`, { date: payDate, ...(payNote.trim() && { note: payNote.trim() }), ...(Number(payAmount) > 0 && { amount: Number(payAmount) }) })).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['payroll-cycle', id] }), onError: (e) => setError(errOf(e)),
  })

  if (isLoading) return <div className="skeleton" style={{ height: 240, borderRadius: 22 }} />
  if (!cycle) return <div className="card" style={{ padding: 24 }}>This payroll run was not found. <Link to="/payroll">Back to payroll</Link></div>

  const cur = user?.tenant?.baseCurrency || 'ZMW'
  const one = cycle.approvalMode === 'one'
  const steps = stepsFor(cycle.approvalMode)
  const step = stepIndex(cycle)
  const isMaker = cycle.approvedBy === user?.id
  const rv = review.data
  const needsTick = !!rv && rv.needsLook > 0
  const exec = async (act: string) => {
    setError(''); setConfirm(null)
    try {
      if (act === 'approve' && needsTick && ticked) await api.post(`/payroll/cycles/${id}/acknowledge`, { open: Object.fromEntries(rv.groups.filter((g: any) => g.severity !== 'info').map((g: any) => [g.key, g.count])) }).catch(() => null)
      await action.mutateAsync(act)
    } catch (e) { setError(errOf(e)) }
  }
  // Anyone whose bank details are missing or not yet checked will be left out of the bank file: say so before it is too late
  const lackBank = precheck.data?.items.find((i: any) => i.key === 'bank')?.count ?? 0
  const lackCheck = precheck.data?.items.find((i: any) => i.key === 'bank_verified')?.count ?? 0
  const lackChanged = precheck.data?.items.find((i: any) => i.key === 'bank_changed')?.count ?? 0
  const bankWarning = lackBank + lackCheck > 0 ? ' WARNING: ' + [lackBank ? lackBank + ' people have no bank details' : '', lackCheck ? lackCheck + ' people have bank details that nobody has checked yet' : ''].filter(Boolean).join(' and ') + '. They will be left out of the bank file, so you would have to pay them another way. Cancel and sort this out first if you can.' + (lackChanged ? ' Also, ' + lackChanged + ' people changed their bank details since the last payroll: make sure those changes are genuine.' : '') : lackChanged ? ' NOTE: ' + lackChanged + ' people changed their bank details since the last payroll. Make sure those changes are genuine.' : ''
  const ask = (act: string, title: string, body: string, button: string) => setConfirm({ action: act, title, body, button })
  const waitingSignoff = cycle.status === 'approved' && !!cycle.financeApprovedBy && cycle.signoffRequired && !cycle.signoffBy
  const total = cycle.progress?.total || 0, done = cycle.progress?.done || 0
  const pct = total ? Math.round((done / total) * 100) : 0

  // ── The one panel that says what to do now ──
  let panel: React.ReactNode = null
  const btn = (label: string, onClick: () => void, o: { primary?: boolean; disabled?: boolean; danger?: boolean } = {}) => <button className={`btn ${o.primary ? 'btn-primary' : 'btn-ghost'}`} disabled={action.isPending || o.disabled} onClick={onClick} style={o.danger ? { color: 'var(--danger)' } : undefined}>{label}</button>
  const head = (n: number, title: string, sub?: React.ReactNode) => <div><div className="dim" style={{ fontSize: 12 }}>Step {n} of {steps.length}</div><h2 style={{ fontSize: 22, marginTop: 2 }}>{title}</h2>{sub && <p className="dim" style={{ margin: '6px 0 0', fontSize: 14, maxWidth: 720 }}>{sub}</p>}</div>
  if (!canAct) {
    panel = <div className="card" style={{ padding: 20 }}><strong>{statusWord(cycle)}</strong><div className="dim" style={{ fontSize: 13, marginTop: 4 }}>Only a Payroll admin can move this run forward. You can look at everything on this page.</div></div>
  } else if (cycle.status === 'draft') {
    const locked = !!cycle.attendanceLockedAt || cycle.offCycle
    panel = (
      <div className="card" style={{ padding: 22, display: 'grid', gap: 14 }}>
        {head(locked ? 2 : 1, locked ? 'Calculate the pay' : 'Get ready', locked ? (cycle.offCycle ? 'An extra payment run pays only the items you add to it. Add them in the "Extra items" tab, then calculate.' : 'Everything below is checked from your records. Fix what you can first, then calculate. Calculating again later is always possible.') : 'Check the list, then lock attendance so nobody changes a day after pay is worked out.')}
        <div style={{ display: 'grid', gap: 8 }}>
          {precheck.data?.items.map((it: any) => <Check key={it.key} it={it} canVerify={canAct} />)}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          {!locked && btn('Lock attendance', () => ask('lock-attendance', 'Lock attendance?', 'Nobody can change attendance for this pay period after this. You can still calculate pay as often as you like.', 'Lock attendance'), { primary: true })}
          {locked && btn('Calculate pay', () => exec('run'), { primary: true })}
          {locked && precheck.data && !precheck.data.ready && <span className="dim" style={{ fontSize: 13 }}>Some things above need a look, but you can calculate now and fix them after.</span>}
        </div>
      </div>
    )
  } else if (cycle.status === 'processing' || (action.isPending && action.variables === 'run')) {
    panel = (
      <div className="card" style={{ padding: 22, display: 'grid', gap: 12 }}>
        {head(2, 'Calculating pay…', 'This takes a moment for a big company. You can leave this page open.')}
        <div className="seg outline" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ height: 34 }}>
          <span className="seg-fill honey" style={{ width: `${Math.max(pct, 4)}%` }} />
          <span style={{ position: 'relative' }}>{total ? `${done} of ${total} people` : 'Starting…'}</span>
        </div>
      </div>
    )
  } else if (cycle.status === 'review') {
    panel = (
      <div className="card" style={{ padding: 22, display: 'grid', gap: 14 }}>
        {head(3, 'Check the numbers', rv ? <>
          <strong>{rv.inRun} of {rv.expected} people</strong> are in this run{rv.leftOut > 0 ? <>, <strong>{rv.leftOut} left out</strong></> : ''}. Net pay is <strong>{money0(rv.net, rv.currency)}</strong>
          {rv.changePct != null && <> ({rv.changePct > 0 ? '+' : ''}{rv.changePct}% on last month)</>}.{' '}
          {rv.needsLook > 0 ? <><strong>{rv.needsLook}</strong> {rv.needsLook === 1 ? 'person or item needs' : 'people or items need'} a look.</> : 'Nothing needs a look.'}</> : 'Reading the results…')}
        {rv?.blockers > 0 && <div className="pill danger" style={{ whiteSpace: 'normal', textTransform: 'none' }}>{rv.blockers} payslip{rv.blockers === 1 ? ' has' : 's have'} pay below zero. Fix {rv.blockers === 1 ? 'it' : 'them'} and calculate again before approving.</div>}
        {cycle.payrollAdmins < 2 && !one && <div className="pill danger" style={{ whiteSpace: 'normal', textTransform: 'none' }}>This company needs two different Payroll admins to approve every run, and it has {cycle.payrollAdmins}. Give someone else the Payroll admin role (Employees › their profile › Login &amp; access), or ask your System admin to change this in Settings › Payroll.</div>}
        {needsTick && <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14 }}><input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} style={{ marginTop: 4 }} /><span>I have looked at the people under <strong>Needs a look</strong> and I am happy to go ahead.</span></label>}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {btn(one ? 'Approve payroll' : 'Give first approval', () => ask('approve', one ? 'Approve this payroll?' : 'Give the first approval?', one ? `You are approving the pay of ${rv?.inRun ?? ''} people, ${rv ? money0(rv.net, rv.currency) : ''} in total. After this you can finalise the payroll.` : `You are approving the pay of ${rv?.inRun ?? ''} people, ${rv ? money0(rv.net, rv.currency) : ''} in total. A different Payroll admin then gives the second approval.`, one ? 'Approve' : 'Give first approval'), { primary: true, disabled: !rv || rv.blockers > 0 || (needsTick && !ticked) })}
          {btn('Calculate again', () => exec('run'))}
        </div>
      </div>
    )
  } else if (cycle.status === 'approved' && !cycle.financeApprovedBy) {
    panel = (
      <div className="card" style={{ padding: 22, display: 'grid', gap: 14 }}>
        {head(step + 1, 'Second approval', isMaker ? 'You gave the first approval. A different Payroll admin must give the second one, so no single person can approve alone.' : 'The first approval is done. Look at the totals once more, then give the second approval.')}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {!isMaker && btn('Give second approval', () => ask('finance-approve', 'Give the second approval?', 'Confirm the totals are right. The next step is to finalise the payroll.', 'Give second approval'), { primary: true })}
          {btn('Reopen to make changes', () => ask('reopen', 'Reopen to make changes?', 'The approvals are cleared and the run goes back to the check step.', 'Reopen'), { danger: true })}
        </div>
      </div>
    )
  } else if (cycle.status === 'approved') {
    panel = (
      <div className="card" style={{ padding: 22, display: 'grid', gap: 14 }}>
        {head(steps.length, 'Finalise the payroll', waitingSignoff ? `This payroll is above the sign-off amount (${cycle.signoffThreshold?.toLocaleString()}). A System admin must sign it off before you can finalise it.` : 'Finalising locks this run for good and sends payslips to your staff. It does not move any money: you pay people from your bank using the bank file.')}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {btn('Finalise payroll', () => ask('disburse', 'Finalise this payroll?', 'This locks the run for good and sends payslips to your staff. It does not move any money: you pay people from your bank using the bank file. It cannot be undone.' + bankWarning, 'Finalise payroll'), { primary: true, disabled: waitingSignoff })}
          {btn('Reopen to make changes', () => ask('reopen', 'Reopen to make changes?', 'The approvals are cleared and the run goes back to the check step.', 'Reopen'), { danger: true })}
        </div>
      </div>
    )
  } else {
    panel = (
      <div className="card" style={{ padding: 22, display: 'grid', gap: 14 }}>
        <div><div className="dim" style={{ fontSize: 12 }}>Finalised{cycle.disbursedAt ? ` on ${fmtDate(cycle.disbursedAt)}` : ''}</div><h2 style={{ fontSize: 22, marginTop: 2 }}>Next: pay your people</h2></div>
        <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 10 }}>
          <li><strong>Give the bank your payment file.</strong> <button className="btn btn-primary btn-sm" onClick={() => setShowBank(true)} style={{ marginLeft: 8 }}>Bank file</button></li>
          <li><strong>Send the figures to your accounts.</strong> <button className="btn btn-ghost btn-sm" onClick={() => setShowAcc(true)} style={{ marginLeft: 8 }}>Accounting export</button></li>
          <li><strong>Payslips:</strong> {cycle.payslipsReleasedAt ? `your staff can see them (released ${fmtDate(cycle.payslipsReleasedAt)}).` : <>not released yet. <button className="btn btn-ghost btn-sm" onClick={() => ask('release-payslips', 'Release payslips now?', 'Your staff can see their payslips straight away. Held-back payslips stay hidden.', 'Release payslips')} style={{ marginLeft: 8 }}>Release payslips</button></>}</li>
          <li><strong>File your returns</strong> with the authorities by the date shown (usually the 10th of next month), then record their reference number.<StatutoryFiles cycleId={id!} canAct={canAct} /></li>
          <li>
            <strong>Record that you paid.</strong>{' '}
            {cycle.paidAt ? <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><span className="pill ok">Paid on {fmtDate(cycle.paidAt)}</span>{cycle.paidAmount != null && (Math.abs(cycle.paidAmount - (cycle.totals?.net ?? 0)) < 0.01 ? <span className="pill ok" style={{ textTransform: 'none' }}>Amount matches the run total</span> : <span className="pill warn" style={{ textTransform: 'none', whiteSpace: 'normal' }}>You paid {money0(cycle.paidAmount, cur)}, the run total is {money0(cycle.totals?.net ?? 0, cur)}: check the difference</span>)}</span> : (
              <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginLeft: 6 }}>
                <input className="input" type="date" aria-label="Date paid" value={payDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setPayDate(e.target.value)} style={{ width: 160 }} />
                <input className="input" aria-label="Amount paid" type="number" step="0.01" min="0" placeholder={'Amount paid (optional), run total ' + money0(cycle.totals?.net ?? 0, cur)} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} style={{ width: 260 }} />
                <input className="input" aria-label="Note" placeholder="Note (optional)" value={payNote} onChange={(e) => setPayNote(e.target.value)} style={{ width: 200 }} />
                <button className="btn btn-primary btn-sm" disabled={markPaid.isPending || !payDate} onClick={() => markPaid.mutate()}>I have paid</button>
              </span>
            )}
          </li>
        </ol>
      </div>
    )
  }

  const tabs: [Tab, string][] = [...(afterRun && rv ? [['look', `Needs a look${rv.needsLook ? ` (${rv.needsLook})` : ''}`] as [Tab, string]] : []), ['everyone', 'Everyone'], ['inputs', 'Extra items']]
  const t = cycle.totals ?? {}
  return (
    <div>
      <button className="btn btn-ghost btn-sm" onClick={() => navigate('/payroll')} style={{ marginBottom: 14 }}>← Payroll</button>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 16 }}>
        <div>
          <h1 style={{ fontSize: 'clamp(30px, 4vw, 44px)' }}>{cycle.offCycle ? 'Extra payment' : fmtPeriod(cycle.payPeriodStart, cycle.payPeriodEnd)}</h1>
          <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className={`pill ${statusTone(cycle)}`} style={{ textTransform: "none" }}>{statusWord(cycle)}</span>
            {cycle.offCycle && <span className="dim" style={{ fontSize: 13 }}>{fmtPeriod(cycle.payPeriodStart, cycle.payPeriodEnd)}{cycle.reason ? ` · ${cycle.reason}` : ''}</span>}
            {cycle.payslipsReleasedAt && <span className="dim" style={{ fontSize: 13 }}>Payslips released {fmtDate(cycle.payslipsReleasedAt)}</span>}
          </div>
        </div>
        {cycle.attendanceAdjustments > 0 && cycle.status !== 'disbursed' && <button className="pill warn" style={{ border: 0, cursor: 'pointer', textTransform: 'none' }} onClick={() => setShowAdj(true)}>{cycle.attendanceAdjustments} attendance change{cycle.attendanceAdjustments === 1 ? '' : 's'} after the lock: review</button>}
      </div>
      {showAdj && <AdjustmentsModal onClose={() => setShowAdj(false)} />}

      <ol aria-label="Steps" style={{ listStyle: 'none', display: 'grid', gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`, gap: 6, margin: '0 0 16px', padding: 0 }}>
        {steps.map((s, i) => (
          <li key={s} aria-current={i === step ? 'step' : undefined}>
            <div className={`seg ${i < step ? 'night' : i === step ? 'honey' : 'outline'}`} style={{ height: 8, padding: 0 }} />
            <div className={i <= step ? '' : 'muted'} style={{ fontSize: 12, marginTop: 6, fontWeight: i === step ? 600 : 400 }}>{s}</div>
          </li>
        ))}
      </ol>

      {error && <div role="alert" className="pill danger" style={{ whiteSpace: 'normal', textTransform: 'none', display: 'block', margin: '0 0 14px', padding: '10px 14px' }}>{error}</div>}
      {panel}

      {hasSlips && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, margin: '16px 0' }}>
          {[['People in this run', String(t.payslips ?? 0)], ['Gross pay', money0(t.gross, cur)], ['Deductions', money0(t.deductions, cur)], ['Net pay (to pay out)', money0(t.net, cur)]].map(([l, v]) => (
            <div key={l} className="card" style={{ padding: 16 }}><div className="dim" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{v}</div></div>
          ))}
        </div>
      )}

      <div className="chips" style={{ margin: '16px 0 14px' }}>
        {tabs.map(([k, label]) => <button key={k} onClick={() => setTab(k)} className={`chip${tab === k ? ' is-on' : ''}`}>{label}</button>)}
      </div>
      {tab === 'look' && rv && <NeedsLook review={rv} onTab={setTab} />}
      {tab === 'everyone' && <PeopleTable cycleId={id!} canAct={canAct && ['draft', 'review', 'approved'].includes(cycle.status)} onError={setError} />}
      {tab === 'inputs' && <InputsPanel cycleId={id!} editable={['draft', 'review'].includes(cycle.status)} currency={cur} approvalMode={cycle.approvalMode} />}

      {showBank && <BankFileModal cycleId={id!} open={showBank} onClose={() => setShowBank(false)} />}
      {showAcc && <AccountingExportModal cycleId={id!} open={showAcc} onClose={() => setShowAcc(false)} />}
      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={confirm?.title || ''} width={460}>
        <p className="dim" style={{ fontSize: 14, marginTop: 0 }}>{confirm?.body}</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
          <button className="btn btn-primary" onClick={() => confirm && exec(confirm.action)}>{confirm?.button ?? 'Confirm'}</button>
        </div>
      </Modal>
    </div>
  )
}

// One line of the "get ready" list: a tick when fine, a mark when it needs a look, with the people behind it
function Check({ it, canVerify }: { it: any; canVerify?: boolean }) {
  const [open, setOpen] = useState(false)
  const verifyAll = useVerifyAllBanks()
  const [note, setNote] = useState('')
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState('')
  const bad = it.status === 'check'
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: '50%', flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, background: bad ? 'var(--warn-bg)' : it.status === 'info' ? 'var(--well)' : 'var(--ok-bg)', color: bad ? 'var(--warn)' : it.status === 'info' ? 'var(--dim)' : 'var(--ok)' }}>{bad ? '!' : it.status === 'info' ? 'i' : <Icon name="check" size={12} stroke={2.4} />}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 14 }}>{it.title}</strong>
          <div className="dim" style={{ fontSize: 13 }}>{it.summary}</div>
          {it.people.length > 0 && <button className="link" style={{ fontSize: 12 }} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} {it.count > it.people.length ? `first ${it.people.length} of ${it.count}` : `${it.count}`} {it.count === 1 ? 'person' : 'people'}</button>}
          {open && <div style={{ fontSize: 13, marginTop: 4 }}>{it.people.map((p: any) => <Link key={p.id} to={`/employees/${p.id}`} style={{ marginRight: 12, display: 'inline-block' }}>{p.name}{p.detail ? ` (${p.detail})` : ''}</Link>)}</div>}
          {bad && canVerify && it.key === 'bank_verified' && <button className="btn btn-primary btn-sm" style={{ marginTop: 6 }} disabled={verifyAll.isPending} onClick={() => { setAskError(''); setAsking(true) }}>Verify all</button>}
          <BankCheckModal open={asking} onClose={() => setAsking(false)} title="Mark all bank details as checked" intro={'This marks the bank details of all ' + it.count + ' people as checked. Do it only after you have compared them with documents from the bank. Details you entered yourself are skipped: another Payroll admin must check those.'} busy={verifyAll.isPending} error={askError} onConfirm={(v) => verifyAll.mutate({ checkedAgainst: v.checkedAgainst, note: v.note }, { onSuccess: (r) => { setAsking(false); setNote(r.verified + ' verified' + (r.skippedOwn ? ', ' + r.skippedOwn + ' skipped because you entered them' : '') + '.') }, onError: (e: any) => setAskError(e?.response?.data?.message || 'That did not work. Please try again.') })} />
          {note && <div className="pill ok" style={{ marginTop: 6, textTransform: 'none', whiteSpace: 'normal' }}>{note}</div>}
          {(bad || it.status === 'info') && it.fix && <Link to={it.fix.path} className="link" style={{ fontSize: 12, marginLeft: it.people.length ? 10 : 0 }}>{it.fix.label} →</Link>}
        </div>
      </div>
    </div>
  )
}
