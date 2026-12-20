import { prisma } from '../../infrastructure/database/prisma'
import { notify, userIdsWithRole } from '../../infrastructure/notifications/notify'
import { AppError } from '../../shared/utils/AppError'
import { AccessUser } from '../../shared/utils/access'
import mongoose from 'mongoose'

// Salary revisions with maker-checker. One person raises a revision (new CTC and monthly wage from the first day of a
// month); someone else approves it. Approval creates the next contract version and ends the current one the day before.
// If the revision starts in a month that was already paid, the difference for each paid month (scaled by the days
// paid that month) is arrears: payroll posts it into an open run as a "Salary Arrear" input, which payroll's own
// maker-checker then approves.

const STAFF = ['payroll_admin']
const isStaff = (u: AccessUser) => u.roleIds.some((r) => STAFF.includes(r))
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const day = (s: string) => new Date(`${s}T00:00:00.000Z`)
const audit = (u: AccessUser, action: string, entityId: string, newValue: any) => prisma.auditLog.create({ data: { tenantId: u.tenantId, userId: u.userId, action, entityType: 'salary_revision', entityId, newValue } })

// MongoDB only: pay made of fixed parts (components), and the revision's extra fields, live outside the Prisma-shaped models
const mongo = () => process.env.DB_PROVIDER === 'mongo'
const col = (n: string) => mongoose.connection.collection(n)
const isFlag = (code: string) => /^NO_/.test(code) // NO_NAPSA style switches are not money
const partsTotal = (c: any) => Object.entries(c ?? {}).filter(([k]) => !isFlag(k)).reduce((t, [, v]) => t + Number(v || 0), 0)
const hasParts = (c: any) => !!c && Object.keys(c).length > 0
// A raise bigger than this percentage also needs a System admin's sign-off (Settings, Payroll). 0 switches it off. Default 25.
export async function signoffPct(tenantId: string): Promise<number> {
  if (!mongo()) return 0
  const t: any = await col('tenants').findOne({ _id: tenantId } as any, { projection: { salarySignoffPct: 1 } })
  const v = t?.salarySignoffPct
  return v === undefined || v === null ? 25 : Number(v)
}

// The latest contract that is running or already agreed for a later date: a new revision builds on that one, so they never overlap
async function currentContract(employeeId: string) {
  return prisma.employeeContract.findFirst({ where: { employeeId, active: true, status: { in: ['running', 'confirmed'] } }, orderBy: { effectiveFrom: 'desc' } })
}

// Arrears: for each month already paid (monthly runs only) on the OLD terms, the regular pay that was actually paid, scaled by new terms / old terms.
// Contracts made of fixed parts compare the sum of the parts (flags like NO_NAPSA are ignored). A month already paid on the new contract adds nothing.
export async function arrearsFor(employeeId: string, tenantId: string, effectiveFrom: Date, from: any, newWage: number, newComponents?: any) {
  const slips = await prisma.payslip.findMany({
    where: { employeeId, payrollCycle: { tenantId, offCycle: { not: true }, status: { in: ['disbursed', 'locked'] }, payPeriodStart: { gte: effectiveFrom } } },
    select: { contractId: true, workingDays: true, paidDays: true, lines: { select: { category: true, amount: true, sourceRefType: true } }, payrollCycle: { select: { payPeriodStart: true } } },
    orderBy: { payrollCycle: { payPeriodStart: 'asc' } },
  })
  const parts = mongo() && hasParts(from.components)
  const oldTotal = parts ? partsTotal(from.components) : Number(from.wageMonthly)
  const newTotal = parts ? partsTotal(newComponents ?? from.components) : newWage
  const ratio = oldTotal > 0 ? newTotal / oldTotal : 1
  const ids = [...new Set(slips.map((s) => s.contractId).filter(Boolean) as string[])]
  const paidOn = ids.length ? await prisma.employeeContract.findMany({ where: { id: { in: ids } }, select: { id: true, effectiveFrom: true } }) : []
  const detail: { month: string; paid: number; paidDays: number; workingDays: number; difference: number }[] = []
  for (const s of slips) {
    const c = paidOn.find((x) => x.id === s.contractId)
    if (c && c.effectiveFrom >= effectiveFrom) continue // that month was already paid on the new terms
    const regular = round2(s.lines.filter((l: any) => ['BASIC', 'ALW'].includes(l.category) && (!l.sourceRefType || l.sourceRefType === 'salary_rule')).reduce((t: number, l: any) => t + Number(l.amount), 0))
    detail.push({ month: ymd(s.payrollCycle.payPeriodStart).slice(0, 7), paid: regular, paidDays: s.paidDays, workingDays: s.workingDays, difference: round2(regular * (ratio - 1)) })
  }
  return { amount: round2(detail.reduce((t, d) => t + d.difference, 0)), detail }
}

const viewBase = async (r: any) => {
  const [emp, users] = await Promise.all([
    prisma.employee.findUnique({ where: { id: r.employeeId }, select: { firstName: true, lastName: true, employeeCode: true } }),
    prisma.user.findMany({ where: { id: { in: [r.requestedBy, r.decidedBy].filter(Boolean) } }, select: { id: true, fullName: true } }),
  ])
  const from = await prisma.employeeContract.findUnique({ where: { id: r.fromContractId }, select: { ctcAnnual: true, wageMonthly: true, currency: true } })
  const nm = (id: string | null) => (id ? users.find((u) => u.id === id)?.fullName ?? null : null)
  return {
    id: r.id, employeeId: r.employeeId, employee: emp ? `${emp.firstName} ${emp.lastName}` : null, employeeCode: emp?.employeeCode ?? null,
    currency: from?.currency ?? null, oldCtcAnnual: Number(from?.ctcAnnual ?? 0), oldWageMonthly: Number(from?.wageMonthly ?? 0),
    newCtcAnnual: Number(r.newCtcAnnual), newWageMonthly: Number(r.newWageMonthly), changePct: from && Number(from.wageMonthly) > 0 ? round2(((Number(r.newWageMonthly) - Number(from.wageMonthly)) / Number(from.wageMonthly)) * 100) : null,
    effectiveFrom: ymd(r.effectiveFrom), reason: r.reason, status: r.status, requestedBy: nm(r.requestedBy), requestedById: r.requestedBy, decidedBy: nm(r.decidedBy), decidedAt: r.decidedAt, decisionNote: r.decisionNote,
    arrearsAmount: r.arrearsAmount == null ? null : Number(r.arrearsAmount), arrearsDetail: r.arrearsDetail, arrearsPosted: !!r.arrearsInputId, newContractId: r.newContractId, createdAt: r.createdAt,
  }
}

// MongoDB-only fields of a revision: the new parts of pay, and the System admin sign-off a big raise needs
async function extrasOf(r: any) {
  if (!mongo()) return { newComponents: null, oldComponents: null, needsSignoff: false, signedOffBy: null }
  const [doc, from]: any[] = await Promise.all([col('salary_revisions').findOne({ _id: r.id } as any), col('employee_contracts').findOne({ _id: r.fromContractId } as any, { projection: { components: 1 } })])
  const signer = doc?.signoffBy ? ((await col('users').findOne({ _id: doc.signoffBy } as any, { projection: { fullName: 1 } })) as any)?.fullName ?? null : null
  return { newComponents: doc?.newComponents ?? null, oldComponents: from?.components ?? null, needsSignoff: !!doc?.needsSignoff, signedOffBy: signer }
}
const view = async (r: any) => ({ ...(await viewBase(r)), ...(await extrasOf(r)) })

export const revisionService = {
  // The terms a new revision builds on: the latest running or agreed contract, with its fixed parts (so the form can prefill them)
  async base(u: AccessUser, employeeId: string) {
    if (!isStaff(u)) throw new AppError('Only Payroll admins see salary revisions', 403)
    const emp = await prisma.employee.findFirst({ where: { id: employeeId, tenantId: u.tenantId, active: true } })
    if (!emp) throw new AppError('Employee not found', 404)
    const c: any = await currentContract(emp.id)
    if (!c) return null
    const raw: any = await col('employee_contracts').findOne({ _id: c.id })
    const parts = Object.fromEntries(Object.entries(raw?.components ?? {}).map(([k, v]) => [k, Number(v)]))
    return { wageMonthly: Number(c.wageMonthly), ctcAnnual: Number(c.ctcAnnual), currency: c.currency, effectiveFrom: ymd(c.effectiveFrom), components: parts }
  },
  async list(u: AccessUser, filter: { status?: string; employeeId?: string }) {
    if (!isStaff(u)) throw new AppError('Only Payroll admins see salary revisions', 403)
    const rows = await prisma.salaryRevision.findMany({ where: { tenantId: u.tenantId, ...(filter.status && { status: filter.status }), ...(filter.employeeId && { employeeId: filter.employeeId }) }, orderBy: { createdAt: 'desc' }, take: 300 })
    const out = []
    for (const r of rows) {
      const v = await view(r)
      // Pending ones show the arrears they would create
      if (r.status === 'pending') { const fromC: any = await prisma.employeeContract.findUnique({ where: { id: r.fromContractId } }); const ex: any = await extrasOf(r); if (fromC) { const a = await arrearsFor(r.employeeId, u.tenantId, r.effectiveFrom, mongo() ? { ...fromC, components: ex.oldComponents } : fromC, v.newWageMonthly, ex.newComponents); Object.assign(v, { arrearsAmount: a.amount, arrearsDetail: a.detail }) } }
      out.push(v)
    }
    return out
  },

  async create(u: AccessUser, b: { employeeId: string; newCtcAnnual: number; newWageMonthly: number; newSalaryStructureId?: string; effectiveFrom: string; reason: string; components?: Record<string, number> }) {
    if (!isStaff(u)) throw new AppError('Only Payroll admins raise salary revisions', 403)
    const emp = await prisma.employee.findFirst({ where: { id: b.employeeId, tenantId: u.tenantId, active: true } })
    if (!emp) throw new AppError('Employee not found', 404)
    if (emp.id === u.employeeId) throw new AppError('You cannot revise your own salary', 403)
    if (!b.effectiveFrom.endsWith('-01')) throw new AppError('A revision starts on the first day of a month', 400)
    if (b.newWageMonthly * 12 > b.newCtcAnnual * 1.0001) throw new AppError('Twelve months of wage cannot be more than the annual CTC', 400)
    const contract = await currentContract(emp.id)
    if (!contract) throw new AppError('This person has no running contract to revise', 400)
    if (day(b.effectiveFrom) <= contract.effectiveFrom) throw new AppError(`The revision must start after the current contract began (${ymd(contract.effectiveFrom)})`, 400)
    if (b.newSalaryStructureId && !(await prisma.salaryStructure.findFirst({ where: { id: b.newSalaryStructureId, tenantId: u.tenantId } }))) throw new AppError('Salary structure not found', 404)
    if (await prisma.salaryRevision.findFirst({ where: { tenantId: u.tenantId, employeeId: emp.id, status: 'pending' } })) throw new AppError('This person already has a revision waiting for approval', 409)
    // Pay made of fixed parts (Basic, Transport, Lunch...): the new amount of every part must be given, so nothing is lost and the raise really changes pay
    const oldParts: any = mongo() ? ((await col('employee_contracts').findOne({ _id: contract.id } as any, { projection: { components: 1 } })) as any)?.components : null
    if (b.components && !mongo()) throw new AppError('Pay made of fixed parts is only available on the MongoDB system', 400)
    if (hasParts(oldParts)) {
      if (!b.components) throw new AppError('This person\'s pay is made of fixed parts (' + Object.keys(oldParts).filter((k) => !isFlag(k)).join(', ') + '). Enter the new amount for each part: the monthly wage alone does not change what they are paid.', 400)
      const missing = Object.keys(oldParts).filter((k) => !(k in b.components!))
      if (missing.length) throw new AppError('Give an amount for every part, including ' + missing.join(', ') + ' (use 0 for none). Nothing may be dropped by accident.', 400)
      const unknown = Object.keys(b.components).filter((k) => !(k in oldParts))
      if (unknown.length) throw new AppError('This person has no part called ' + unknown.join(', ') + '.', 400)
    } else if (b.components) throw new AppError('This person is paid from the monthly wage, not from fixed parts.', 400)
    const oldWage = Number(contract.wageMonthly)
    const pct = oldWage > 0 ? ((b.newWageMonthly - oldWage) / oldWage) * 100 : 0
    const limit = await signoffPct(u.tenantId)
    const big = limit > 0 && pct > limit
    const r = await prisma.salaryRevision.create({ data: { tenantId: u.tenantId, employeeId: emp.id, fromContractId: contract.id, newCtcAnnual: b.newCtcAnnual, newWageMonthly: b.newWageMonthly, newSalaryStructureId: b.newSalaryStructureId ?? null, effectiveFrom: day(b.effectiveFrom), reason: b.reason, requestedBy: u.userId } })
    if (mongo() && (b.components || big)) await col('salary_revisions').updateOne({ _id: r.id } as any, { $set: { ...(b.components && { newComponents: b.components }), needsSignoff: big } })
    await audit(u, 'SALARY_REVISION_RAISED', r.id, { employeeId: emp.id, from: Number(contract.wageMonthly), to: b.newWageMonthly, effectiveFrom: b.effectiveFrom, ...(b.components && { components: b.components }), changePct: Math.round(pct * 100) / 100, needsSystemAdminSignoff: big })
    if (big) await notify({ tenantId: u.tenantId, userIds: (await userIdsWithRole(u.tenantId, 'system_admin')).filter((id) => id !== u.userId && id !== emp.userId), type: 'salary.revision', title: 'A big pay rise needs your sign-off', body: `${emp.firstName} ${emp.lastName}: a rise of ${Math.round(pct)}% from ${b.effectiveFrom}. Open Pay review, then Revisions, to sign it off. A Payroll admin can approve it after that.`, link: '/compensation', entityType: 'salary_revision', entityId: r.id })
    const approvers = (await userIdsWithRole(u.tenantId, 'payroll_admin')).filter((id) => id !== u.userId && id !== emp.userId)
    await notify({ tenantId: u.tenantId, userIds: approvers, type: 'salary.revision', title: `Salary revision for ${emp.firstName} ${emp.lastName} needs approval`, body: `From ${b.effectiveFrom}: ${b.reason}`, link: '/compensation', entityType: 'salary_revision', entityId: r.id })
    return view(r)
  },

  async decide(u: AccessUser, id: string, approve: boolean, note?: string) {
    if (!isStaff(u)) throw new AppError('Only Payroll admins approve salary revisions', 403)
    const r = await prisma.salaryRevision.findFirst({ where: { id, tenantId: u.tenantId } })
    if (!r) throw new AppError('Revision not found', 404)
    if (r.status !== 'pending') throw new AppError(`This revision is already ${r.status}`, 400)
    if (r.requestedBy === u.userId) throw new AppError('A revision must be approved by someone other than the person who raised it', 403)
    if (r.employeeId === u.employeeId) throw new AppError('You cannot approve your own salary', 403)
    if (!approve && !note) throw new AppError('Give a reason for rejecting', 400)
    const from: any = await prisma.employeeContract.findUnique({ where: { id: r.fromContractId } })
    if (!from) throw new AppError('The contract being revised no longer exists', 409)
    const ex: any = await extrasOf(r)
    if (approve && ex.needsSignoff && !ex.signedOffBy) throw new AppError('This rise is bigger than your company allows without a System admin. Ask a System admin to sign it off first.', 409)
    if (approve && mongo()) from.components = ex.oldComponents
    if (!approve) {
      await prisma.salaryRevision.update({ where: { id }, data: { status: 'rejected', decidedBy: u.userId, decidedAt: new Date(), decisionNote: note } })
      await audit(u, 'SALARY_REVISION_REJECTED', id, { note })
      return view(await prisma.salaryRevision.findUniqueOrThrow({ where: { id } }))
    }
    const arrears = await arrearsFor(r.employeeId, u.tenantId, r.effectiveFrom, from, Number(r.newWageMonthly), ex.newComponents)
    const today = day(new Date().toISOString().slice(0, 10))
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.salaryRevision.updateMany({ where: { id, status: 'pending' }, data: { status: 'approved', decidedBy: u.userId, decidedAt: new Date(), decisionNote: note ?? null, arrearsAmount: arrears.amount, arrearsDetail: arrears.detail as any } })
      if (!claimed.count) throw new AppError('Someone else just decided this revision', 409)
      await tx.employeeContract.update({ where: { id: from.id }, data: { effectiveUntil: new Date(r.effectiveFrom.getTime() - 86_400_000) } })
      const next = await tx.employeeContract.create({
        data: {
          employeeId: r.employeeId, salaryStructureId: r.newSalaryStructureId ?? from.salaryStructureId, gradeBandId: from.gradeBandId, ctcAnnual: r.newCtcAnnual, wageMonthly: r.newWageMonthly,
          currency: from.currency, variablePayPercent: from.variablePayPercent, noticePeriodDays: from.noticePeriodDays, effectiveFrom: r.effectiveFrom,
          status: r.effectiveFrom <= today ? 'running' : 'confirmed', version: from.version + 1, previousContractId: from.id, revisionReason: r.reason, approvedBy: u.userId,
        },
      })
      await tx.salaryRevision.update({ where: { id }, data: { newContractId: next.id } })
      return next
    })
    if (mongo() && hasParts(ex.oldComponents)) await col('employee_contracts').updateOne({ _id: result.id } as any, { $set: { components: ex.newComponents ?? ex.oldComponents } })
    await audit(u, 'SALARY_REVISION_APPROVED', id, { newContractId: result.id, arrears: arrears.amount, partsKept: hasParts(ex.oldComponents) })
    const who: any = await prisma.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true } })
    if (who?.userId) await notify({ tenantId: u.tenantId, userIds: [who.userId], type: 'salary.revised', title: 'Your pay is changing', body: `Your pay changes from ${ymd(r.effectiveFrom)}. Your payslip will show the new figures. Ask HR if you have any questions.`, link: '/payroll', entityType: 'salary_revision', entityId: id })
    return view(await prisma.salaryRevision.findUniqueOrThrow({ where: { id } }))
  },

  // A System admin signs off a rise bigger than the company's limit; a Payroll admin can then approve it
  async signoff(u: AccessUser, id: string) {
    if (!u.roleIds.includes('system_admin')) throw new AppError('Only a System admin can sign off a big pay rise', 403)
    const r = await prisma.salaryRevision.findFirst({ where: { id, tenantId: u.tenantId } })
    if (!r) throw new AppError('Revision not found', 404)
    if (r.status !== 'pending') throw new AppError(`This revision is already ${r.status}`, 400)
    if (r.employeeId === u.employeeId) throw new AppError('You cannot sign off your own pay', 403)
    if (r.requestedBy === u.userId) throw new AppError('Someone other than the person who raised it must sign it off', 403)
    const ex: any = await extrasOf(r)
    if (!ex.needsSignoff) throw new AppError('This rise does not need a sign-off', 400)
    await col('salary_revisions').updateOne({ _id: id } as any, { $set: { signoffBy: u.userId, signoffAt: new Date() } })
    await audit(u, 'SALARY_REVISION_SIGNED_OFF', id, {})
    return view(await prisma.salaryRevision.findUniqueOrThrow({ where: { id } }))
  },

  async cancel(u: AccessUser, id: string) {
    const r = await prisma.salaryRevision.findFirst({ where: { id, tenantId: u.tenantId } })
    if (!r || !isStaff(u)) throw new AppError('Revision not found', 404)
    if (r.status !== 'pending') throw new AppError(`This revision is already ${r.status}`, 400)
    await prisma.salaryRevision.update({ where: { id }, data: { status: 'cancelled' } })
    await audit(u, 'SALARY_REVISION_CANCELLED', id, {})
    return { cancelled: true }
  },

  // Arrears go into an open run (draft or review) as an approved-later payroll input
  async postArrears(u: AccessUser, id: string, cycleId: string) {
    if (!isStaff(u)) throw new AppError('Only Payroll admins post arrears', 403)
    const r = await prisma.salaryRevision.findFirst({ where: { id, tenantId: u.tenantId } })
    if (!r) throw new AppError('Revision not found', 404)
    if (r.status !== 'approved') throw new AppError('Approve the revision first', 400)
    if (r.arrearsInputId) throw new AppError('These arrears are already posted', 400)
    // worked out again now, so a month paid after the approval is counted too
    const fromC: any = await prisma.employeeContract.findUnique({ where: { id: r.fromContractId } })
    const ex: any = await extrasOf(r)
    const fresh = fromC ? await arrearsFor(r.employeeId, u.tenantId, r.effectiveFrom, mongo() ? { ...fromC, components: ex.oldComponents } : fromC, Number(r.newWageMonthly), ex.newComponents) : null
    if (fresh) await prisma.salaryRevision.update({ where: { id }, data: { arrearsAmount: fresh.amount, arrearsDetail: fresh.detail as any } })
    const amount = fresh ? fresh.amount : Number(r.arrearsAmount ?? 0)
    if (amount <= 0) throw new AppError(amount < 0 ? 'The revision lowered pay: recover the difference with a deduction input instead' : 'There are no arrears for this revision', 400)
    const cycle = await prisma.payrollCycle.findFirst({ where: { id: cycleId, tenantId: u.tenantId } })
    if (!cycle) throw new AppError('Payroll run not found', 404)
    if (!['draft', 'review'].includes(cycle.status)) throw new AppError(`That payroll run is ${cycle.status}; pick one that is still open`, 400)
    let type = await prisma.payrollInputType.findFirst({ where: { tenantId: u.tenantId, code: { in: ['ARREAR', 'ARREARS'] } } })
    if (!type) type = await prisma.payrollInputType.create({ data: { tenantId: u.tenantId, name: 'Salary Arrear', code: 'ARREAR', category: 'earnings', description: 'Arrear payment from prior period' } })
    const months = ((r.arrearsDetail as any[]) ?? []).map((d) => d.month).join(', ')
    const input = await prisma.payrollInput.create({ data: { payrollCycleId: cycle.id, employeeId: r.employeeId, inputTypeId: type.id, amount, description: `Salary revision arrears (${months})`.slice(0, 250), addedBy: u.userId } })
    await prisma.salaryRevision.update({ where: { id }, data: { arrearsInputId: input.id, arrearsPostedAt: new Date() } })
    await prisma.auditLog.create({ data: { tenantId: u.tenantId, userId: u.userId, action: 'PAYROLL_INPUT_ADDED', entityType: 'payroll_input', entityId: input.id, newValue: { salaryRevisionId: id, employeeId: r.employeeId, amount } } })
    return { posted: true, payrollInputId: input.id, amount }
  },
}
