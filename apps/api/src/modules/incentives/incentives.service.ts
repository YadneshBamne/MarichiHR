import { prisma } from '../../infrastructure/database/prisma'
import { notify, userIdsWithRole, userIdOfEmployee } from '../../infrastructure/notifications/notify'
import { AppError } from '../../shared/utils/AppError'
import { AccessUser, getReportingSubtreeIds } from '../../shared/utils/access'
import { checkBudget, budgetAlerts, assertWithinBudgetAfter } from './incentive-extras.service'

// Incentives paid through payroll. Who may do what:
//  - nominate: HR admins (anyone but themselves) and managers (people in their reporting line)
//  - approve / reject: HR admins, never their own nomination
//  - post approved awards into a draft/review payroll run: HR or payroll admins; each becomes a payroll input,
//    which payroll then approves like any input (by someone other than the person who posted it)

const DEFAULT_TYPES = [
  { code: 'SPOT', name: 'Spot award', description: 'Thank-you for outstanding work, given on the spot', input: 'MANUAL_BONUS' },
  { code: 'REFERRAL', name: 'Referral bonus', description: 'For referring someone who joined', input: 'REFERRAL' },
  { code: 'PERFORMANCE', name: 'Performance bonus', description: 'For results against goals', input: 'MANUAL_BONUS' },
  { code: 'FESTIVAL', name: 'Festival bonus', description: 'Seasonal or festival payout', input: 'MANUAL_BONUS' },
]

const isHR = (u: AccessUser) => u.roleIds.includes('hr_admin')
const canPost = (u: AccessUser) => u.roleIds.includes('payroll_admin')
const audit = (user: AccessUser, action: string, entityId: string, newValue?: any) =>
  prisma.auditLog.create({ data: { tenantId: user.tenantId, userId: user.userId, action, entityType: 'incentive', entityId, newValue } })

async function find(user: AccessUser, id: string) {
  const i = await prisma.incentive.findFirst({ where: { id, tenantId: user.tenantId }, include: { type: true } })
  if (!i) throw new AppError('Incentive not found', 404)
  return i
}

// Variable pay worked out from review ratings is CTC x variable % x payout %: HR approves it but must not be able to work back to a salary
const hiddenFromHr = (i: any, u?: AccessUser) => !!u && !canPost(u) && !u.roleIds.includes('compliance_officer') && /^Variable pay:/.test(String(i.reason ?? ''))
const view = (i: any, people: Map<string, string>, u?: AccessUser) => ({
  id: i.id, employeeId: i.employeeId, employee: people.get(`e:${i.employeeId}`) ?? null, type: i.type?.name, typeId: i.typeId,
  amount: hiddenFromHr(i, u) ? null : Number(i.amount), amountHidden: hiddenFromHr(i, u), currency: i.currency, reason: i.reason, status: i.status,
  nominatedBy: people.get(`u:${i.nominatedByUserId}`) ?? null, nominatedByUserId: i.nominatedByUserId,
  decidedBy: i.decidedByUserId ? people.get(`u:${i.decidedByUserId}`) ?? null : null, decidedAt: i.decidedAt, decisionNote: i.decisionNote,
  payrollCycleId: i.payrollCycleId, postedAt: i.postedAt, createdAt: i.createdAt, formula: hiddenFromHr(i, u) ? null : (i.formula ?? null), schemeId: i.schemeId ?? null,
})

async function names(rows: { employeeId: string; nominatedByUserId: string; decidedByUserId: string | null }[]) {
  const [emps, users] = await Promise.all([
    prisma.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, firstName: true, lastName: true, employeeCode: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.nominatedByUserId, r.decidedByUserId].filter(Boolean) as string[]))] } }, select: { id: true, fullName: true } }),
  ])
  return new Map<string, string>([
    ...emps.map((e) => [`e:${e.id}`, `${e.firstName} ${e.lastName} (${e.employeeCode})`] as [string, string]),
    ...users.map((u) => [`u:${u.id}`, u.fullName] as [string, string]),
  ])
}

export const incentiveService = {
  // The company's incentive types; the defaults are created the first time anyone looks
  async types(user: AccessUser) {
    let rows = await prisma.incentiveType.findMany({ where: { tenantId: user.tenantId }, orderBy: { name: 'asc' } })
    if (!rows.length) {
      const inputs = await prisma.payrollInputType.findMany({ where: { tenantId: user.tenantId, category: 'earnings' }, select: { id: true, code: true } })
      const inputOf = (code: string) => inputs.find((i) => i.code === code)?.id ?? inputs[0]?.id ?? null
      await prisma.incentiveType.createMany({ data: DEFAULT_TYPES.map((t) => ({ tenantId: user.tenantId, code: t.code, name: t.name, description: t.description, payrollInputTypeId: inputOf(t.input) })), skipDuplicates: true })
      rows = await prisma.incentiveType.findMany({ where: { tenantId: user.tenantId }, orderBy: { name: 'asc' } })
    }
    return rows.map((t) => ({ id: t.id, code: t.code, name: t.name, description: t.description, defaultAmount: t.defaultAmount == null ? null : Number(t.defaultAmount), maxAmount: t.maxAmount == null ? null : Number(t.maxAmount), payrollInputTypeId: t.payrollInputTypeId, active: t.active }))
  },

  async saveType(user: AccessUser, id: string | null, body: { name?: string; code?: string; description?: string | null; defaultAmount?: number | null; maxAmount?: number | null; payrollInputTypeId?: string | null; active?: boolean }) {
    if (body.payrollInputTypeId && !(await prisma.payrollInputType.findFirst({ where: { id: body.payrollInputTypeId, tenantId: user.tenantId, category: 'earnings' } }))) {
      throw new AppError('Pick a payroll earning to pay this as', 400)
    }
    if (body.defaultAmount != null && body.maxAmount != null && body.defaultAmount > body.maxAmount) throw new AppError('The default amount is above the cap', 400)
    if (id) {
      const t = await prisma.incentiveType.findFirst({ where: { id, tenantId: user.tenantId } })
      if (!t) throw new AppError('Incentive type not found', 404)
      const { code: _c, ...rest } = body
      const updated = await prisma.incentiveType.update({ where: { id }, data: rest })
      await audit(user, 'INCENTIVE_TYPE_UPDATED', id, rest)
      return updated
    }
    try {
      const created = await prisma.incentiveType.create({ data: { tenantId: user.tenantId, name: body.name!, code: body.code!, description: body.description ?? null, defaultAmount: body.defaultAmount ?? null, maxAmount: body.maxAmount ?? null, payrollInputTypeId: body.payrollInputTypeId ?? null } })
      await audit(user, 'INCENTIVE_TYPE_CREATED', created.id, { name: created.name, code: created.code })
      return created
    } catch (err: any) {
      if (err?.code === 'P2002') throw new AppError('That code is already used', 409)
      throw err
    }
  },

  // HR and payroll see everything; managers what they nominated plus their team's; employees their own awards
  async list(user: AccessUser, filter: { status?: string }) {
    const status = filter.status ? { status: filter.status } : {}
    let where: any = { tenantId: user.tenantId, ...status }
    if (!canPost(user) && !isHR(user) && !user.roleIds.includes('compliance_officer')) {
      const team = user.roleIds.includes('manager') && user.employeeId ? await getReportingSubtreeIds(user.employeeId, user.tenantId) : []
      where = {
        tenantId: user.tenantId, ...status,
        OR: [
          { nominatedByUserId: user.userId },
          ...(team.length ? [{ employeeId: { in: team } }] : []),
          ...(user.employeeId ? [{ employeeId: user.employeeId, status: { in: ['approved', 'posted'] } }] : []),
        ],
      }
    }
    const rows: any[] = await prisma.incentive.findMany({ where, include: { type: true }, orderBy: { createdAt: 'desc' }, take: 500 })
    // A posted award whose payroll input was removed goes back to approved, so it can be posted again and is never lost
    const posted = rows.filter((r) => r.status === 'posted' && r.payrollInputId)
    if (posted.length) {
      const alive = new Set((await prisma.payrollInput.findMany({ where: { id: { in: posted.map((r) => r.payrollInputId as string) } }, select: { id: true } })).map((x) => x.id))
      for (const r of posted.filter((x) => !alive.has(x.payrollInputId))) {
        await prisma.incentive.updateMany({ where: { id: r.id, status: 'posted' }, data: { status: 'approved', payrollCycleId: null, payrollInputId: null, postedAt: null } })
        await audit(user, 'INCENTIVE_RETURNED_TO_APPROVED', r.id, { reason: 'its payroll input was removed' })
        Object.assign(r, { status: 'approved', payrollCycleId: null, payrollInputId: null, postedAt: null })
      }
    }
    const people = await names(rows)
    return rows.map((r) => view(r, people, user))
  },

  async nominate(user: AccessUser, body: { employeeId: string; typeId: string; amount: number; reason: string }) {
    const [emp, type, tenant] = await Promise.all([
      prisma.employee.findFirst({ where: { id: body.employeeId, tenantId: user.tenantId, active: true } }),
      prisma.incentiveType.findFirst({ where: { id: body.typeId, tenantId: user.tenantId, active: true } }),
      prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { baseCurrency: true } }),
    ])
    if (!emp || !type) throw new AppError('Employee or incentive type not found', 404)
    if (emp.id === user.employeeId) throw new AppError('You cannot nominate yourself', 403)
    if (!isHR(user)) {
      const team = user.roleIds.includes('manager') && user.employeeId ? await getReportingSubtreeIds(user.employeeId, user.tenantId) : []
      if (!team.includes(emp.id)) throw new AppError('You can only nominate people in your team', 403)
    }
    if (type.maxAmount != null && body.amount > Number(type.maxAmount)) throw new AppError(`${type.name} is capped at ${Number(type.maxAmount)}`, 400)
    const budget = await checkBudget(user, body.amount)
    const i = await prisma.incentive.create({ data: { tenantId: user.tenantId, employeeId: emp.id, typeId: type.id, amount: body.amount, currency: tenant?.baseCurrency ?? 'USD', reason: body.reason, nominatedByUserId: user.userId } })
    try { await assertWithinBudgetAfter(user, i.id) } catch (e) { await prisma.incentive.delete({ where: { id: i.id } }); throw e }
    await audit(user, 'INCENTIVE_NOMINATED', i.id, { employeeId: emp.id, type: type.name, amount: body.amount })
    if (budget) await budgetAlerts(user, budget.id)
    const hrs = (await userIdsWithRole(user.tenantId, 'hr_admin')).filter((id) => id !== user.userId)
    await notify({ tenantId: user.tenantId, userIds: hrs, type: 'incentive.nominated', title: `${type.name} nomination`, body: `${emp.firstName} ${emp.lastName} · ${body.amount} ${i.currency}`, link: '/incentives', entityType: 'incentive', entityId: i.id })
    return i
  },

  async decide(user: AccessUser, id: string, approve: boolean, note?: string) {
    const i = await find(user, id)
    if (i.status !== 'nominated') throw new AppError(`This incentive is already ${i.status}`, 400)
    if (i.nominatedByUserId === user.userId) throw new AppError('A nomination must be approved by someone other than the person who made it', 403)
    if (i.employeeId === user.employeeId) throw new AppError('You cannot decide on your own incentive', 403)
    if (!approve && !note) throw new AppError('Give a reason for rejecting', 400)
    if (approve) {
      // the rules may have changed since it was nominated
      if (!(i.type as any).active) throw new AppError(`${i.type.name} has been switched off, so it cannot be approved now.`, 400)
      if (i.type.maxAmount != null && Number(i.amount) > Number(i.type.maxAmount)) throw new AppError(`${i.type.name} is now capped at ${Number(i.type.maxAmount)}, which is less than this award.`, 400)
      if (!(await prisma.employee.findFirst({ where: { id: i.employeeId, tenantId: user.tenantId, active: true }, select: { id: true } }))) throw new AppError('This person is no longer in the company, so the award cannot be approved.', 400)
    }
    const done = await prisma.incentive.updateMany({ where: { id, status: 'nominated' }, data: { status: approve ? 'approved' : 'rejected', decidedByUserId: user.userId, decidedAt: new Date(), decisionNote: note ?? null } })
    if (!done.count) throw new AppError('This incentive was just decided by someone else', 409)
    await audit(user, approve ? 'INCENTIVE_APPROVED' : 'INCENTIVE_REJECTED', id, { note: note ?? null, employeeId: i.employeeId, amount: Number(i.amount) })
    // Redeemed kudos points come back when the redemption is rejected
    if (!approve) await prisma.kudosPoint.deleteMany({ where: { tenantId: user.tenantId, incentiveId: id, points: { lt: 0 } } })
    const employeeUser = await userIdOfEmployee(user.tenantId, i.employeeId)
    await notify({ tenantId: user.tenantId, userIds: [i.nominatedByUserId], type: 'incentive.decided', title: `${i.type.name} ${approve ? 'approved' : 'rejected'}`, body: note ?? `${Number(i.amount)} ${i.currency}`, link: '/incentives', entityType: 'incentive', entityId: id })
    if (approve && employeeUser) await notify({ tenantId: user.tenantId, userIds: [employeeUser], type: 'incentive.awarded', title: `You received a ${i.type.name.toLowerCase()}`, body: `${Number(i.amount)} ${i.currency} · ${i.reason}`, link: '/incentives', entityType: 'incentive', entityId: id })
    return find(user, id)
  },

  async cancel(user: AccessUser, id: string) {
    const i = await find(user, id)
    if (i.nominatedByUserId !== user.userId && !isHR(user) && !canPost(user)) throw new AppError('Only the nominator, HR or Payroll can cancel this', 403)
    if (!['nominated', 'approved'].includes(i.status)) throw new AppError(i.status === 'posted' ? 'This award is already in a payroll run. Remove it from the run first.' : `This incentive is already ${i.status}`, 400)
    if (i.status === 'approved' && !isHR(user) && !canPost(user)) throw new AppError('Once approved, only HR or Payroll can cancel it', 403)
    await prisma.incentive.update({ where: { id }, data: { status: 'cancelled' } })
    if (i.status === 'approved') { const eu = await userIdOfEmployee(user.tenantId, i.employeeId); if (eu) await notify({ tenantId: user.tenantId, userIds: [eu], type: 'incentive.decided', title: `Your ${i.type.name.toLowerCase()} was withdrawn`, body: 'It will not be paid. Ask HR if you want to know why.', link: '/incentives', entityType: 'incentive', entityId: id }) }
    await prisma.kudosPoint.deleteMany({ where: { tenantId: user.tenantId, incentiveId: id, points: { lt: 0 } } })
    await audit(user, 'INCENTIVE_CANCELLED', id)
    return { cancelled: true }
  },

  // Approved awards -> payroll inputs in a draft/review run (one input per award)
  async post(user: AccessUser, cycleId: string, ids: string[]) {
    if (!canPost(user)) throw new AppError('Only HR or payroll admins can post incentives to payroll', 403)
    const cycle = await prisma.payrollCycle.findFirst({ where: { id: cycleId, tenantId: user.tenantId } })
    if (!cycle) throw new AppError('Payroll run not found', 404)
    if (!['draft', 'review'].includes(cycle.status)) throw new AppError(`That payroll run is ${cycle.status}; pick one that is still open`, 400)
    const rows = await prisma.incentive.findMany({ where: { id: { in: ids }, tenantId: user.tenantId, status: 'approved' }, include: { type: true } })
    if (rows.length !== new Set(ids).size) throw new AppError('Only approved incentives that have not been posted can be posted', 400)
    const fallback = await prisma.payrollInputType.findFirst({ where: { tenantId: user.tenantId, category: 'earnings', active: true }, orderBy: { createdAt: 'asc' } })
    const posted: string[] = [], skipped: { id: string; employee: string; reason: string }[] = []
    const who = await names(rows as any)
    for (const i of rows) {
      const inputTypeId = i.type.payrollInputTypeId ?? fallback?.id
      if (!inputTypeId) throw new AppError('Set up a payroll earning type first', 400)
      const label = (who.get('e:' + i.employeeId) ?? i.employeeId).replace(/ \(.*\)$/, '')
      const [emp, contract] = await Promise.all([
        prisma.employee.findFirst({ where: { id: i.employeeId, tenantId: user.tenantId, active: true }, select: { id: true } }),
        prisma.employeeContract.findFirst({ where: { employeeId: i.employeeId, active: true, status: 'running' }, select: { currency: true } }),
      ])
      if (!emp) { skipped.push({ id: i.id, employee: label, reason: 'No longer in the company' }); continue }
      if (!contract) { skipped.push({ id: i.id, employee: label, reason: 'No running contract, so payroll would not pay it' }); continue }
      if (contract.currency !== i.currency) { skipped.push({ id: i.id, employee: label, reason: 'Their contract is in ' + contract.currency + ' but the award is in ' + i.currency }); continue }
      const claimed = await prisma.incentive.updateMany({ where: { id: i.id, status: 'approved' }, data: { status: 'posted', payrollCycleId: cycle.id, postedAt: new Date() } })
      if (!claimed.count) continue
      try {
        const input = await prisma.payrollInput.create({ data: { payrollCycleId: cycle.id, employeeId: i.employeeId, inputTypeId, amount: i.amount, description: i.reason.slice(0, 250), addedBy: user.userId } })
        await prisma.incentive.update({ where: { id: i.id }, data: { payrollInputId: input.id } })
        await prisma.auditLog.create({ data: { tenantId: user.tenantId, userId: user.userId, action: 'PAYROLL_INPUT_ADDED', entityType: 'payroll_input', entityId: input.id, newValue: { incentiveId: i.id, employeeId: i.employeeId, amount: Number(i.amount) } } })
        await audit(user, 'INCENTIVE_POSTED', i.id, { payrollCycleId: cycle.id, payrollInputId: input.id })
        const eu = await userIdOfEmployee(user.tenantId, i.employeeId)
        if (eu) await notify({ tenantId: user.tenantId, userIds: [eu], type: 'incentive.awarded', title: 'Your ' + i.type.name.toLowerCase() + ' is in this month\'s payroll', body: 'It will be paid once the payroll run is approved and finalised. It shows as its own line on your payslip.', link: '/payroll', entityType: 'incentive', entityId: i.id })
        posted.push(i.id)
      } catch (e: any) {
        // give the award back rather than leave it marked posted with nothing in payroll
        await prisma.incentive.updateMany({ where: { id: i.id, status: 'posted' }, data: { status: 'approved', payrollCycleId: null, postedAt: null, payrollInputId: null } })
        skipped.push({ id: i.id, employee: label, reason: e?.message || 'Could not be posted' })
      }
    }
    return { posted: posted.length, skipped }
  },
}
