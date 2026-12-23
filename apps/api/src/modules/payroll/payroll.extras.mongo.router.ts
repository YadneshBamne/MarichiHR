import { Router } from 'express'
import { z } from 'zod'
import mongoose from 'mongoose'
import { authenticate } from '../../middleware/auth.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { tenantModules } from '../../middleware/module.middleware.mongo'
import { Employee, EmployeeContract, OrgUnit, Payslip, PayrollCycle, Tenant, AuditLog } from '../../infrastructure/mongo/mongo'
import { decryptField } from '../../shared/utils/crypto'
import { payrollPrefs, payrollService } from './payroll.mongo'
import { renderPayslipHtml, normalizeTemplate } from './payslip.pdf'

// The payroll run screen's extras (MongoDB API only): the company's payroll choices, the pre-run checklist, the review summary with the
// "needs a look" list, the paged people list, "paid at the bank", and the payslip layout. The run itself stays in payroll.mongo.ts.
export const payrollExtrasRouter = Router()
payrollExtrasRouter.use(authenticate)

const col = (n: string) => mongoose.connection.collection(n)
const ok = (res: any, data: unknown, status = 200) => res.status(status).json({ success: true, data })
const has = (req: any, ...roles: string[]) => req.user.roleIds.some((r: string) => roles.includes(r))
const staff = (req: any) => { if (!has(req, 'payroll_admin', 'compliance_officer')) throw new AppError('Only Payroll staff can see this', 403) }
const settingsReader = (req: any) => { if (!has(req, 'payroll_admin', 'compliance_officer', 'system_admin', 'hr_admin')) throw new AppError('Only admins can see this', 403) } // no pay in it, so HR may read it too
const idp = z.object({ id: z.string().uuid() })
const dstr = (d: any) => new Date(d).toISOString().slice(0, 10)
const n2 = (v: number) => Math.round(v * 100) / 100
const fmt = (v: number, cur: string) => `${cur} ${n2(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
const nameOf = (e: any) => `${e.firstName} ${e.lastName}`

// ─── The company's payroll choices ───
payrollExtrasRouter.get('/settings', asyncHandler(async (req, res) => {
  settingsReader(req)
  const p = await payrollPrefs(req.user!.tenantId)
  ok(res, { ...p, canChangeApprovals: has(req, 'system_admin'), payrollAdmins: await mongoose.connection.collection('users').countDocuments({ tenantId: req.user!.tenantId, active: true, 'userRoles.roleName': 'payroll_admin' } as any) })
}))
payrollExtrasRouter.put('/settings', validate(z.object({ body: z.object({ changeLimitPct: z.number().min(1).max(100).optional(), approvals: z.enum(['one', 'two']).optional(), blockFinalise: z.boolean().optional(), signoffPct: z.number().int().min(0).max(1000).optional() }).strict() })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const { changeLimitPct, approvals, blockFinalise, signoffPct } = req.body
  if (signoffPct !== undefined) {
    if (!has(req, 'system_admin')) throw new AppError('Only a System admin can change how big a pay rise may be before it needs their sign-off', 403)
    await Tenant.updateOne({ _id: tenantId }, { $set: { salarySignoffPct: signoffPct } })
  }
  if (blockFinalise !== undefined) {
    if (!has(req, 'payroll_admin', 'system_admin')) throw new AppError('Only a Payroll admin or System admin can change this', 403)
    await Tenant.updateOne({ _id: tenantId }, { $set: { payrollBlockFinalise: blockFinalise } })
  }
  if (changeLimitPct !== undefined) {
    if (!has(req, 'payroll_admin', 'system_admin')) throw new AppError('Only a Payroll admin or System admin can change this', 403)
    await Tenant.updateOne({ _id: tenantId }, { $set: { payrollChangeLimitPct: changeLimitPct } })
  }
  if (approvals !== undefined) {
    if (!has(req, 'system_admin')) throw new AppError('Only a System admin can change how many Payroll admins approve', 403)
    const open = await PayrollCycle.exists({ tenantId, status: { $in: ['processing', 'review', 'approved'] } })
    if (open) throw new AppError('Finish or reopen the payroll runs that are in progress first, then change this', 409)
    await Tenant.updateOne({ _id: tenantId }, { $set: { payrollApprovals: approvals } })
  }
  await AuditLog.create({ tenantId, userId, action: 'PAYROLL_SETTINGS_CHANGED', entityType: 'tenant', entityId: tenantId, newValue: { changeLimitPct, approvals, blockFinalise, signoffPct } })
  ok(res, await payrollPrefs(tenantId))
}))

// ─── Payslip layout the company chooses ───
const TemplateBody = z.object({ title: z.string().max(40), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/), headerNote: z.string().max(200), footerNote: z.string().max(300), showLogo: z.boolean(), showEmployerContributions: z.boolean(), showDays: z.boolean() }).strict()
const canTemplate = (req: any) => { if (!has(req, 'payroll_admin', 'hr_admin', 'system_admin')) throw new AppError('Only Payroll, HR or System admins can change the payslip layout', 403) }
payrollExtrasRouter.get('/payslip-template', asyncHandler(async (req, res) => {
  canTemplate(req)
  const t: any = await Tenant.findById(req.user!.tenantId).select('payslipTemplate').lean()
  ok(res, normalizeTemplate(t?.payslipTemplate))
}))
payrollExtrasRouter.put('/payslip-template', validate(z.object({ body: TemplateBody })), asyncHandler(async (req, res) => {
  canTemplate(req)
  const { tenantId, userId } = req.user!
  await Tenant.updateOne({ _id: tenantId }, { $set: { payslipTemplate: normalizeTemplate(req.body) } })
  await AuditLog.create({ tenantId, userId, action: 'PAYSLIP_TEMPLATE_CHANGED', entityType: 'tenant', entityId: tenantId })
  ok(res, normalizeTemplate(req.body))
}))
// A preview with made-up pay, so nobody's real payslip is shown to someone who may not see pay
payrollExtrasRouter.post('/payslip-template/preview', validate(z.object({ body: TemplateBody })), asyncHandler(async (req, res) => {
  canTemplate(req)
  const t: any = await Tenant.findById(req.user!.tenantId).lean()
  const line = (category: string, name: string, amount: number) => ({ category, name, amount, code: name })
  const sample = {
    currency: t?.baseCurrency || 'USD', status: 'approved', workingDays: 22, paidDays: 22, lwpDays: 0, grossEarnings: 10000, totalDeductions: 1886, netPay: 8114,
    employee: { firstName: 'Sample', lastName: 'Person', employeeCode: 'EMP0000' }, payrollCycle: { payPeriodStart: new Date(), payPeriodEnd: new Date() },
    lines: [line('BASIC', 'Basic pay', 6000), line('ALW', 'Housing allowance', 2500), line('ALW', 'Transport allowance', 1500), line('DED', 'Pension (employee)', 500), line('TAX', 'Income tax', 1386), line('EMP_CONTRIB', 'Pension (employer)', 500)],
  }
  ok(res, { html: renderPayslipHtml(sample, t?.name || 'Your company', { ...t, payslipTemplate: req.body }) })
}))

// ─── Shared reading helpers ───
async function cycleOf(req: any) {
  staff(req)
  const c: any = await PayrollCycle.findOne({ _id: String(req.params.id), tenantId: req.user.tenantId }).lean()
  if (!c) throw new AppError('Payroll cycle not found', 404)
  return c
}
// People a run is meant to cover (everyone active, narrowed by the run's legal entity and pay group)
import { routeOf } from './payment-route'
const eligible = (c: any) => ({ tenantId: c.tenantId, active: true, employmentStatus: { $ne: 'terminated' }, ...(c.legalEntityId && { legalEntityId: c.legalEntityId }), ...(c.payGroupId && { payGroupId: c.payGroupId }) })

// ─── Before the run: is everything ready? ───
payrollExtrasRouter.get('/cycles/:id/precheck', validate(z.object({ params: idp })), asyncHandler(async (req, res) => {
  const c = await cycleOf(req)
  const tenantId = c.tenantId
  const mods = await tenantModules(tenantId)
  const emps: any[] = await Employee.find(eligible(c)).select('firstName lastName employeeCode hireDate bankName bankAccountNo bankVerified payMethod momoNetwork momoNumber momoVerified').lean()
  const ids = emps.map((e) => e._id)
  const contracts: any[] = c.offCycle ? [] : await EmployeeContract.find({ employeeId: { $in: ids }, active: true, status: { $in: ['running', 'expired'] }, effectiveFrom: { $lte: c.payPeriodEnd }, $or: [{ effectiveUntil: null }, { effectiveUntil: { $exists: false } }, { effectiveUntil: { $gte: c.payPeriodStart } }] }).lean()
  const cBy = new Map<string, any>(contracts.map((k) => [k.employeeId, k]))
  const pick = (list: any[], extra?: (e: any) => string) => list.slice(0, 30).map((e) => ({ id: e._id, name: nameOf(e), code: e.employeeCode, ...(extra && { detail: extra(e) }) }))
  const items: any[] = []
  const add = (key: string, title: string, summary: string, status: 'ok' | 'check' | 'info', count: number, people: any[] = [], fix?: { label: string; path: string }) => items.push({ key, title, summary, status: count === 0 && status !== 'info' ? 'ok' : status, count, people, fix })
  if (c.offCycle) {
    add('inputs', 'Payments to include', 'An extra payment run pays only the items you add to it. Add them in the "Extra items" tab, then run.', 'info', 0)
  } else {
    if (mods.includes('attendance')) add('attendance', 'Attendance is locked', c.attendanceLockedAt ? 'Attendance for this period is locked, so nobody can change it while you work.' : 'Lock attendance first, so nobody changes a day after you have calculated pay.', 'check', c.attendanceLockedAt ? 0 : 1)
    const noContract = emps.filter((e) => !cBy.has(e._id))
    add('contract', 'Everyone has a current contract', noContract.length ? `${noContract.length} people have no current contract and will be left out.` : 'Everyone has a current contract.', 'check', noContract.length, pick(noContract), { label: 'Open the people list', path: '/employees' })
    const noStructure = emps.filter((e) => cBy.has(e._id) && !cBy.get(e._id).salaryStructureId)
    add('structure', 'Every contract has a salary structure', noStructure.length ? `${noStructure.length} contracts have no salary structure and will be left out.` : 'Every contract has a salary structure.', 'check', noStructure.length, pick(noStructure), { label: 'Salary structures', path: '/compensation' })
    const paid = emps.filter((e) => cBy.has(e._id))
    const viaBank = paid.filter((e) => routeOf(e) === 'bank'), viaMomo = paid.filter((e) => routeOf(e) === 'mobile_money')
    const noBank = viaBank.filter((e) => !e.bankName || !e.bankAccountNo)
    add('bank', 'Bank details are in', noBank.length ? `${noBank.length} people have no bank details. They are paid in the run, but the bank file leaves them out.` : 'Everyone has bank details.', 'check', noBank.length, pick(noBank), { label: 'Open the people list', path: '/employees' })
    const unverified = viaBank.filter((e) => e.bankName && e.bankAccountNo && !e.bankVerified)
    const noMomo = viaMomo.filter((e) => !e.momoNetwork || !e.momoNumber), uncheckedMomo = viaMomo.filter((e) => e.momoNetwork && e.momoNumber && !e.momoVerified)
    if (viaMomo.length) {
      add('momo', 'Mobile money numbers are in', noMomo.length ? `${noMomo.length} people are paid by mobile money but have no network or number. The mobile money list leaves them out.` : 'Everyone paid by mobile money has a number.', 'check', noMomo.length, pick(noMomo), { label: 'Open people', path: '/employees' })
      add('momo_verified', 'Mobile money numbers are checked', uncheckedMomo.length ? `${uncheckedMomo.length} mobile money numbers have not been checked by a second Payroll admin yet. The mobile money list leaves them out until then.` : 'All mobile money numbers have been checked.', 'check', uncheckedMomo.length, pick(uncheckedMomo), { label: 'Open people', path: '/employees' })
    }
    add('bank_verified', 'Bank details are checked', unverified.length ? `${unverified.length} people have bank details that a second person has not checked yet. The bank file leaves them out until then.` : 'All bank details have been checked.', 'check', unverified.length, pick(unverified), { label: 'Open the people list', path: '/employees' })
    // Bank details changed since the last finalised payroll: a changed account is the usual way pay is diverted, so ask for a second look
    const lastDone: any = await PayrollCycle.findOne({ tenantId, status: { $in: ['disbursed', 'locked'] }, _id: { $ne: c._id } }).sort({ disbursedAt: -1 }).select('disbursedAt').lean()
    const since = lastDone?.disbursedAt ? new Date(lastDone.disbursedAt) : new Date(Date.now() - 35 * 86400000)
    const changes: any[] = await col('audit_logs').find({ tenantId, action: 'BANK_DETAILS_UPDATED', entityId: { $in: paid.map((e) => e._id) }, createdAt: { $gt: since } } as any).project({ entityId: 1, createdAt: 1 }).toArray()
    const changedAt = new Map<string, Date>(changes.map((x) => [String(x.entityId), x.createdAt]))
    const changed = paid.filter((e) => changedAt.has(e._id))
    add('bank_changed', 'Bank details changed since the last payroll', changed.length ? `${changed.length} ${changed.length === 1 ? 'person has' : 'people have'} new bank details since the last payroll. Check each change is genuine before you pay: a changed account is the usual way pay is stolen.` : 'No bank details were changed since the last payroll.', 'check', changed.length, pick(changed, (e) => `Changed ${dstr(changedAt.get(e._id)!)}`))
    // Two people on one account (could be a couple, could be a made-up employee)
    const byAcct = new Map<string, any[]>()
    for (const e of paid) { if (!e.bankAccountNo) continue; let n = ''; try { n = decryptField(e.bankAccountNo) } catch { continue } const k = (e.bankName || '') + '|' + n; byAcct.set(k, [...(byAcct.get(k) ?? []), e]) }
    const sharedWith = new Map<string, string>()
    for (const g of byAcct.values()) if (g.length > 1) for (const e of g) sharedWith.set(e._id, g.filter((x) => x._id !== e._id).map(nameOf).join(', '))
    const shared = paid.filter((e) => sharedWith.has(e._id))
    add('bank_shared', 'Two people on one bank account', shared.length ? `${shared.length} people share a bank account with a colleague. That is fine for a couple, but check none of them is a made-up employee.` : 'Nobody shares a bank account.', 'check', shared.length, pick(shared, (e) => `Same account as ${sharedWith.get(e._id)}`))
    // Zambia: the numbers the authorities ask for
    const tn: any = await Tenant.findById(tenantId).select('primaryCountry employerNumbers legalName name').lean()
    if (tn?.primaryCountry === 'ZM') {
      const idRows: any[] = await col('employee_identities').find({ tenantId, employeeId: { $in: paid.map((e) => e._id) } } as any).project({ employeeId: 1, documentType: 1 }).toArray()
      const hasId = (id: string, re: RegExp) => idRows.some((r) => r.employeeId === id && re.test(String(r.documentType)))
      const noNrc = paid.filter((e) => !hasId(e._id, /nrc|national/i)), noSsn = paid.filter((e) => !hasId(e._id, /napsa|ssn|social/i))
      const lacking = paid.filter((e) => noNrc.includes(e) || noSsn.includes(e))
      add('ids', 'NRC and NAPSA numbers', lacking.length ? `${noNrc.length} people have no NRC number and ${noSsn.length} have no NAPSA number. They are still paid, but the NAPSA and ZRA returns will have gaps for them.` : 'Everyone has an NRC and a NAPSA number.', 'check', lacking.length, pick(lacking, (e) => [noNrc.includes(e) ? 'no NRC' : '', noSsn.includes(e) ? 'no NAPSA number' : ''].filter(Boolean).join(', ')))
      const en = tn.employerNumbers ?? {}, missing = [!en.tpin && 'TPIN', !en.napsa && 'NAPSA employer number', !en.nhima && 'NHIMA employer number'].filter(Boolean) as string[]
      add('employer', 'Your company numbers', missing.length ? `Missing: ${missing.join(', ')}. They are printed on the statutory returns.` : 'TPIN, NAPSA and NHIMA numbers are on file.', 'check', missing.length, [], { label: 'Add them in Settings, Payroll', path: '/settings/payroll' })
    }
    // Rates payroll uses that nobody has confirmed with the authority yet: say so, in words
    if (tn?.primaryCountry) {
      const rows: any[] = await col('statutory_tables').find({ country: tn.primaryCountry, effectiveFrom: { $lte: c.payPeriodEnd } } as any).sort({ effectiveFrom: -1 }).toArray()
      const latest = new Map<string, any>()
      for (const r of rows) if (!r.tenantId && !latest.has(r.code)) latest.set(r.code, r)
      const open = [...latest.values()].filter((r) => r.verified === false && !/WHT|MIN_WAGE|GRATUITY/.test(r.code))
      add('rates', 'Tax and contribution rates', open.length ? `${open.map((r) => r.name || r.code).join(', ')} ${open.length === 1 ? 'has' : 'have'} not been confirmed with the authority yet. Payslips use the best published figure. Ask your accountant to check it before you pay.` : 'All the rates used are confirmed against the authority.', 'info', open.length, [], { label: 'See the rates and where each comes from', path: '/tax' })
    }
    const joiners = paid.filter((e) => e.hireDate && e.hireDate >= c.payPeriodStart && e.hireDate <= c.payPeriodEnd)
    add('joiners', 'New people this period', 'They are paid for the days they worked.', 'info', joiners.length, pick(joiners, (e) => `Started ${dstr(e.hireDate)}`))
    const exits: any[] = await col('employee_exits').find({ tenantId, status: { $ne: 'cancelled' }, lastWorkingDate: { $lte: c.payPeriodEnd }, employeeId: { $in: ids } } as any).toArray()
    const leavers = emps.filter((e) => exits.some((x) => x.employeeId === e._id))
    add('leavers', 'People who are leaving', 'They are paid through their final settlement, not this run.', 'info', leavers.length, pick(leavers))
    if (mods.includes('leave')) {
      const pend: any[] = await col('leave_requests').find({ tenantId, status: 'pending', startDate: { $lte: c.payPeriodEnd }, endDate: { $gte: c.payPeriodStart } } as any).limit(500).toArray()
      const who = emps.filter((e) => pend.some((p) => p.employeeId === e._id))
      add('leave', 'Leave requests are decided', who.length ? `${pend.length} leave requests in this period are still waiting for a decision. Unpaid leave changes pay, so decide them first.` : 'No leave request in this period is waiting.', 'check', who.length, pick(who), { label: 'Open Approvals', path: '/approvals' })
    }
  }
  const unapproved = await col('payroll_inputs').countDocuments({ payrollCycleId: c._id, approvedBy: { $in: [null, undefined] } } as any)
  add('pending_inputs', 'Extra items are approved', unapproved ? `${unapproved} extra items (bonuses, deductions) are not approved yet and will NOT be in pay until they are approved and you run payroll again.` : 'No extra item is waiting for approval.', 'check', unapproved)
  ok(res, { items, ready: items.every((i) => i.status !== 'check'), checked: items.filter((i) => i.status !== 'info').length })
}))

// ─── After the run: summary and what needs a look ───
const SKIP_WORDS: [RegExp, string][] = [
  [/No running contract/i, 'No current contract'], [/no salary structure/i, 'The contract has no salary structure'], [/does not overlap/i, 'Not employed during this period'],
  [/No working days/i, 'No working days in this period'], [/Exiting on/i, 'Leaving: paid through the final settlement'], [/No inputs for this person/i, 'Nothing added for them in this extra run'], [/No approved inputs/i, 'Nothing approved for them in this extra run'],
]
const plainSkip = (r: string) => SKIP_WORDS.find(([re]) => re.test(r))?.[1] ?? r

// Why a person's pay moved: the biggest differences between this month's payslip and last month's, in plain words
function explain(prev: any, cur: any, cr: string): string {
  const parts: [number, string][] = []
  const by = (ps: any) => { const m = new Map<string, { name: string; amount: number; cat: string }>(); for (const l of ps.lines ?? []) if (!['GROSS', 'NET', 'EMP_CONTRIB'].includes(l.category)) { const k = l.code || l.name; m.set(k, { name: l.name, cat: l.category, amount: (m.get(k)?.amount ?? 0) + Number(l.amount) }) } return m }
  const a = by(prev), b = by(cur)
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k), y = b.get(k), d = (y?.amount ?? 0) - (x?.amount ?? 0)
    if (Math.abs(d) < 0.5) continue
    const sign = (y ?? x)!.cat === 'DED' || (y ?? x)!.cat === 'TAX' ? -1 : 1
    parts.push([Math.abs(d), `${(y ?? x)!.name} ${!x ? 'is new' : !y ? 'is gone' : d * sign > 0 ? 'went up' : 'went down'} (${d * sign > 0 ? '+' : '−'}${fmt(Math.abs(d), cr)} on pay)`])
  }
  if (cur.lwpDays !== prev.lwpDays) parts.push([1e9, `${cur.lwpDays} unpaid leave day${cur.lwpDays === 1 ? '' : 's'} (last month ${prev.lwpDays})`])
  return parts.sort((p, q) => q[0] - p[0]).slice(0, 3).map((p) => p[1]).join('; ') || 'No single line explains it: check the payslip.'
}

payrollExtrasRouter.get('/cycles/:id/review', validate(z.object({ params: idp })), asyncHandler(async (req, res) => {
  const c = await cycleOf(req)
  const tenantId = c.tenantId
  const [var_, expected, t] = await Promise.all([payrollService.getVarianceReport(c._id, tenantId), Employee.countDocuments(eligible(c)), Tenant.findById(tenantId).select('baseCurrency').lean() as Promise<any>])
  const cur = t?.baseCurrency || 'USD'
  const slips: any[] = await Payslip.find({ payrollCycleId: c._id }).select('employeeId netPay currency').lean()
  const net = n2(slips.reduce((s, p) => s + p.netPay, 0))
  const prevNet = var_.previousCycleId ? n2(((await Payslip.aggregate([{ $match: { payrollCycleId: var_.previousCycleId } }, { $group: { _id: null, net: { $sum: '$netPay' } } }])) as any[])[0]?.net ?? 0) : null
  const report = c.runReport ?? null
  const skipped: any[] = report?.skipped ?? []
  const groups: any[] = []
  const g = (key: string, title: string, why: string, severity: 'stop' | 'check' | 'info', people: any[], count = people.length) => { if (count) groups.push({ key, title, why, severity, count, people: people.slice(0, 200) }) }
  const rows: any[] = var_.rows
  const row = (r: any, detail?: string) => ({ id: r.employeeId, name: r.name, code: r.employeeCode, ...(detail && { detail }) })
  g('negative', 'Pay below zero', 'These payslips would take money from the person. Fix them and run payroll again before approving.', 'stop', rows.filter((r) => r.flags.includes('negative_net')).map((r) => row(r, fmt(r.netPay, cur))))
  const skippedIds = new Set(skipped.map((s) => s.employeeId))
  const leftOut = [...skipped.filter((s) => !/^Exiting on|No inputs for this person/.test(s.reason)).map((s) => ({ id: s.employeeId, name: s.name, code: s.employeeCode, detail: plainSkip(s.reason) })), ...var_.missing.filter((m: any) => !skippedIds.has(m.employeeId)).map((m: any) => ({ id: m.employeeId, name: m.name, code: m.employeeCode, detail: 'Was paid last month, not in this run' }))]
  g('left_out', 'Left out of this run', 'These people are not in this run, so this run will not pay them.', 'check', leftOut)
  g('leaving', 'Leaving the company', 'Paid through their final settlement, not through this run.', 'info', skipped.filter((s) => /^Exiting on/.test(s.reason)).map((s) => ({ id: s.employeeId, name: s.name, code: s.employeeCode, detail: plainSkip(s.reason) })))
  const big = rows.filter((r) => r.flags.includes('net_change_over_threshold'))
  const ids = big.slice(0, 100).map((r) => r.employeeId)
  const [curSlips, prevSlips]: any[] = await Promise.all([Payslip.find({ payrollCycleId: c._id, employeeId: { $in: ids } }).lean(), var_.previousCycleId ? Payslip.find({ payrollCycleId: var_.previousCycleId, employeeId: { $in: ids } }).lean() : []])
  const cb = new Map<string, any>(curSlips.map((p: any) => [p.employeeId, p])), pb = new Map<string, any>(prevSlips.map((p: any) => [p.employeeId, p]))
  g('big_change', `Pay changed by more than ${var_.thresholdPct}%`, 'Last month and this month differ a lot. Check that the reason is right.', 'check', big.map((r) => row(r, `${fmt(r.previousNetPay, cur)} → ${fmt(r.netPay, cur)} (${r.changePct > 0 ? '+' : ''}${r.changePct}%)${cb.get(r.employeeId) && pb.get(r.employeeId) ? '. ' + explain(pb.get(r.employeeId), cb.get(r.employeeId), cur) : ''}`)))
  g('zero_pay', 'Nothing to pay', 'These payslips have no earnings.', 'check', rows.filter((r) => r.flags.includes('zero_gross')).map((r) => row(r)))
  g('no_bank', 'No bank details', 'They are paid in this run, but the bank file leaves them out until HR adds their bank details.', 'check', rows.filter((r) => r.flags.includes('no_bank_details')).map((r) => row(r)))
  g('bank_unverified', 'Bank details not checked yet', 'A second person has to check the bank details before the bank file includes them.', 'check', rows.filter((r) => r.flags.includes('bank_unverified')).map((r) => row(r)))
  g('tax_high', 'Unusually high tax', 'Tax is more than 45% of pay. Check the salary and tax setup.', 'check', rows.filter((r) => r.flags.includes('tax_over_45_percent')).map((r) => row(r)))
  if (var_.unapprovedInputs > 0) groups.push({ key: 'pending_inputs', title: 'Extra items not approved yet', why: `${var_.unapprovedInputs} bonuses or deductions are not in pay because nobody has approved them. Approve them, then run payroll again.`, severity: 'check', count: var_.unapprovedInputs, people: [], tab: 'inputs' })
  const covered = /^(No bank details|Bank details not verified|Payroll input)/
  // other notes from the calculation, one group per kind of note (the same note on 200 people is one line, not 200)
  const noted = new Map<string, any[]>()
  for (const [who, list] of Object.entries((report?.warnings ?? {}) as Record<string, string[]>)) for (const w of list) if (!covered.test(w)) {
    const kind = /^No attendance records/.test(w) ? 'No attendance records for this period, so they are paid for the full period' : w.replace(/\d{4}-\d{2}-\d{2}/g, 'a day')
    noted.set(kind, [...(noted.get(kind) ?? []), { id: who, name: who.replace(/^\S+\s/, ''), code: who.split(' ')[0], detail: w }])
  }
  // the notes are keyed by employee code and name: find the real ids so each person links to their profile and is counted once
  const idOf = new Map<string, string>(((await Employee.find({ tenantId, employeeCode: { $in: [...new Set([...noted.values()].flat().map((p) => p.code))] } }).select('employeeCode').lean()) as any[]).map((e) => [e.employeeCode, e._id]))
  for (const list of noted.values()) for (const p of list) p.id = idOf.get(p.code) ?? p.id
  let n = 0
  for (const [kind, people] of noted) g(`other${n++}`, kind.length > 110 ? kind.slice(0, 107) + '…' : kind, 'The calculation noticed this and did what it says. Check it is what you want.', 'check', people.map((p) => ({ ...p, detail: p.detail === kind ? undefined : p.detail })))
  g('lwp', 'Unpaid leave', 'Pay is lower because of unpaid leave days.', 'info', rows.filter((r) => r.flags.includes('lwp_days')).map((r) => row(r, `${r.lwpDays} day${r.lwpDays === 1 ? '' : 's'}`)))
  g('new_people', 'New this month', 'Not in last month’s run.', 'info', rows.filter((r) => r.flags.includes('new_in_cycle')).map((r) => row(r)))
  g('manual', 'Has an extra item', 'A bonus, deduction or other manual item is in their pay.', 'info', rows.filter((r) => r.flags.includes('manual_input')).map((r) => row(r)))
  ok(res, {
    currency: cur, ranAt: report?.at ?? null, expected, inRun: slips.length, leftOut: leftOut.length, net, previousNet: prevNet, changePct: prevNet ? n2(((net - prevNet) / prevNet) * 100) : null, limitPct: var_.thresholdPct,
    groups, needsLook: new Set(groups.filter((x) => x.severity !== 'info').flatMap((x) => (x.people.length ? x.people.map((p: any) => p.id) : [x.key]))).size, blockers: groups.filter((x) => x.severity === 'stop').reduce((s, x) => s + x.count, 0),
  })
}))
// The approver ticked "I have looked at these": kept in the audit trail with what was open at the time
payrollExtrasRouter.post('/cycles/:id/acknowledge', validate(z.object({ params: idp, body: z.object({ open: z.record(z.string(), z.number().int().min(0)) }).strict() })), asyncHandler(async (req, res) => {
  const c = await cycleOf(req)
  if (!has(req, 'payroll_admin')) throw new AppError('Only a Payroll admin can do this', 403)
  await AuditLog.create({ tenantId: c.tenantId, userId: req.user!.userId, action: 'PAYROLL_REVIEW_ACKNOWLEDGED', entityType: 'payroll_cycle', entityId: c._id, newValue: req.body.open })
  ok(res, { recorded: true })
}))

// ─── The people list: 20 a page, search, filter ───
payrollExtrasRouter.get('/cycles/:id/people', validate(z.object({ params: idp, query: z.object({ page: z.coerce.number().int().min(1).default(1), search: z.string().max(80).optional(), filter: z.enum(['all', 'check', 'held']).default('all'), orgUnitId: z.string().uuid().optional() }) })), asyncHandler(async (req, res) => {
  const c = await cycleOf(req)
  const q0 = req.query as Record<string, string | undefined> // the validator checks the query but does not fill in defaults
  const page = Math.max(1, Math.floor(Number(q0.page)) || 1), search = q0.search, orgUnitId = q0.orgUnitId, filter = q0.filter ?? 'all'
  const LIMIT = 20
  let empIds: string[] | null = null
  if (search || orgUnitId) {
    const q = String(search ?? '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rx = q && { $regex: q, $options: 'i' }
    const found: any[] = await Employee.find({ tenantId: c.tenantId, ...(orgUnitId && { orgUnitId }), ...(rx && { $or: [{ firstName: rx }, { lastName: rx }, { employeeCode: rx }] }) }).select('_id').limit(5000).lean()
    empIds = found.map((e) => e._id)
  }
  let flagged: Map<string, string[]> | null = null
  if (filter === 'check') {
    const v = await payrollService.getVarianceReport(c._id, c.tenantId)
    flagged = new Map<string, string[]>(v.rows.filter((r: any) => r.flags.some((f: string) => !['manual_input', 'new_in_cycle', 'lwp_days'].includes(f))).map((r: any) => [r.employeeId, r.flags]))
    empIds = empIds ? empIds.filter((i) => flagged!.has(i)) : [...flagged.keys()]
  }
  const where: any = { payrollCycleId: c._id, ...(empIds && { employeeId: { $in: empIds } }), ...(filter === 'held' && { withheld: true }) }
  const [total, docs]: any[] = await Promise.all([Payslip.countDocuments(where), Payslip.find(where).select('-lines -workedDays').sort({ employeeId: 1 }).lean()])
  // sort by employee code in memory (the code lives on the employee), then cut the page
  const emps: any[] = await Employee.find({ _id: { $in: docs.map((d: any) => d.employeeId) } }).select('employeeCode firstName lastName orgUnitId').lean()
  const E = new Map<string, any>(emps.map((e) => [e._id, e]))
  docs.sort((a: any, b: any) => String(E.get(a.employeeId)?.employeeCode).localeCompare(String(E.get(b.employeeId)?.employeeCode), undefined, { numeric: true }))
  const pageDocs = docs.slice((page - 1) * LIMIT, page * LIMIT)
  const flags = flagged ?? new Map<string, string[]>(((await payrollService.getVarianceReport(c._id, c.tenantId)) as any).rows.map((r: any) => [r.employeeId, r.flags]))
  const items = pageDocs.map((p: any) => ({ id: p._id, employeeId: p.employeeId, name: E.get(p.employeeId) ? nameOf(E.get(p.employeeId)) : '—', code: E.get(p.employeeId)?.employeeCode, paidDays: p.paidDays, workingDays: p.workingDays, unpaidLeaveDays: p.lwpDays, gross: p.grossEarnings, deductions: p.totalDeductions, net: p.netPay, currency: p.currency, held: !!p.withheld, heldReason: p.withheldReason ?? null, flags: flags.get(p.employeeId) ?? [] }))
  const units: any[] = await OrgUnit.find({ tenantId: c.tenantId, active: { $ne: false } }).select('name').sort({ name: 1 }).lean()
  ok(res, { items, total, page, pages: Math.max(1, Math.ceil(total / LIMIT)), departments: units.map((u) => ({ id: u._id, name: u.name })) })
}))

// ─── "I have paid this at the bank" ───
payrollExtrasRouter.post('/cycles/:id/mark-paid', validate(z.object({ params: idp, body: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().trim().max(200).optional(), amount: z.number().positive().max(1_000_000_000).optional() }).strict() })), asyncHandler(async (req, res) => {
  const c = await cycleOf(req)
  if (!has(req, 'payroll_admin')) throw new AppError('Only a Payroll admin can record that the money was paid', 403)
  if (!['disbursed', 'locked'].includes(c.status)) throw new AppError('Finalise the payroll first, then record the payment', 400)
  if (c.paidAt) throw new AppError('The payment is already recorded', 409)
  const when = new Date(`${req.body.date}T00:00:00.000Z`)
  if (when.getTime() > Date.now() + 86400000) throw new AppError('The payment date cannot be in the future', 400)
  const r = await PayrollCycle.updateOne({ _id: c._id, tenantId: c.tenantId, paidAt: { $in: [null, undefined] } }, { $set: { paidAt: when, paidBy: req.user!.userId, paidNote: req.body.note ?? null, paidAmount: req.body.amount ?? null } })
  if (!r.modifiedCount) throw new AppError('The payment is already recorded', 409)
  await AuditLog.create({ tenantId: c.tenantId, userId: req.user!.userId, action: 'PAYROLL_MARKED_PAID', entityType: 'payroll_cycle', entityId: c._id, newValue: { date: req.body.date, note: req.body.note, amount: req.body.amount } })
  const agg: any[] = await Payslip.aggregate([{ $match: { payrollCycleId: c._id } }, { $group: { _id: null, net: { $sum: '$netPay' } } }])
  const expected = n2(Number(agg[0]?.net ?? 0)), diff = req.body.amount === undefined ? null : n2(req.body.amount - expected)
  ok(res, { paidAt: when, expected, paid: req.body.amount ?? null, difference: diff, matches: diff === null ? null : Math.abs(diff) < 0.01 })
}))
