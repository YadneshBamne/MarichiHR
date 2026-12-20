import { z } from 'zod'
import { prisma } from '../../infrastructure/database/prisma'
import { notify, userIdsWithRole } from '../../infrastructure/notifications/notify'
import { AppError } from '../../shared/utils/AppError'
import { AccessUser, getReportingSubtreeIds } from '../../shared/utils/access'
import { revisionService } from './revisions.service'
import mongoose from 'mongoose'

// Compensation review cycles. Payroll opens a cycle with a budget (% of each manager's team annual CTC). Managers
// recommend an increase % for each direct report and see only team totals, never a person's pay; totals are hidden
// for teams smaller than MIN_GROUP so an aggregate cannot reveal one salary. Payroll approves or rejects each
// recommendation and applies approved ones as salary revisions (which a second Payroll admin then approves).
export const MIN_GROUP = 3
const isPayroll = (u: AccessUser) => u.roleIds.includes('payroll_admin')
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const audit = (u: AccessUser, action: string, entityId: string, newValue: any) => prisma.auditLog.create({ data: { tenantId: u.tenantId, userId: u.userId, action, entityType: 'comp_review', entityId, newValue } })
// MongoDB: pay made of fixed parts (Basic, Transport...) is scaled part by part, so a review raise really changes what is paid
const isFlag = (code: string) => /^NO_/.test(code)
async function partsOf(tenantId: string, employeeIds: string[]): Promise<Map<string, Record<string, number>>> {
  if (process.env.DB_PROVIDER !== 'mongo' || !employeeIds.length) return new Map()
  const rows: any[] = await mongoose.connection.collection('employee_contracts').find({ employeeId: { $in: employeeIds }, active: true, status: 'running' } as any, { projection: { employeeId: 1, components: 1 } }).toArray()
  return new Map(rows.filter((r) => r.components && Object.keys(r.components).length).map((r) => [r.employeeId, r.components]))
}
const scaleParts = (parts: Record<string, number>, pct: number) => Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, isFlag(k) ? v : round2(Number(v) * (1 + pct / 100))]))

export const CycleBody = z.object({ name: z.string().trim().min(2).max(80), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-01$/, 'A review takes effect on the 1st of a month'), budgetPercent: z.number().min(0).max(50) }).strict()
export const RecommendBody = z.object({ items: z.array(z.object({ employeeId: z.string().uuid(), increasePercent: z.number().min(0).max(100), note: z.string().trim().max(300).optional() }).strict()).min(1).max(200) }).strict()

async function contracts(tenantId: string, employeeIds: string[]) {
  const rows = await prisma.employeeContract.findMany({ where: { employeeId: { in: employeeIds }, active: true, status: 'running', employee: { tenantId } }, select: { employeeId: true, ctcAnnual: true, wageMonthly: true, currency: true } })
  return new Map(rows.map((c) => [c.employeeId, { ctc: Number(c.ctcAnnual), wage: Number(c.wageMonthly), currency: c.currency }]))
}

async function directReports(u: AccessUser) {
  if (!u.employeeId) return []
  return prisma.employee.findMany({ where: { tenantId: u.tenantId, managerId: u.employeeId, active: true }, select: { id: true, firstName: true, lastName: true, employeeCode: true }, orderBy: { firstName: 'asc' } })
}

async function loadCycle(u: AccessUser, id: string) {
  const c = await prisma.compReviewCycle.findFirst({ where: { id, tenantId: u.tenantId } })
  if (!c) throw new AppError('Review cycle not found', 404)
  return c
}

export const compReviewService = {
  async cycles(u: AccessUser) {
    if (!isPayroll(u) && !u.roleIds.includes('manager')) throw new AppError('Only Payroll and managers take part in reviews', 403)
    const rows = await prisma.compReviewCycle.findMany({ where: { tenantId: u.tenantId }, orderBy: { createdAt: 'desc' }, include: { _count: { select: { recommendations: true } } } })
    return rows.map((c) => ({ id: c.id, name: c.name, effectiveFrom: ymd(c.effectiveFrom), budgetPercent: c.budgetPercent, status: c.status, recommendations: c._count.recommendations }))
  },
  async create(u: AccessUser, b: z.infer<typeof CycleBody>) {
    if (!isPayroll(u)) throw new AppError('Only Payroll admins open a review', 403)
    if (await prisma.compReviewCycle.findFirst({ where: { tenantId: u.tenantId, name: b.name } })) throw new AppError('A review with that name exists', 409)
    const c = await prisma.compReviewCycle.create({ data: { tenantId: u.tenantId, name: b.name, effectiveFrom: new Date(`${b.effectiveFrom}T00:00:00Z`), budgetPercent: b.budgetPercent, createdBy: u.userId } })
    await audit(u, 'COMP_REVIEW_OPENED', c.id, { name: b.name, effectiveFrom: b.effectiveFrom, budgetPercent: b.budgetPercent })
    const withReports = new Set((await prisma.employee.findMany({ where: { tenantId: u.tenantId, active: true, managerId: { not: null } }, select: { managerId: true } })).map((e: any) => e.managerId))
    const managerUsers = new Set((await prisma.employee.findMany({ where: { tenantId: u.tenantId, id: { in: [...withReports] as string[] } }, select: { userId: true } })).map((e: any) => e.userId))
    await notify({ tenantId: u.tenantId, userIds: (await userIdsWithRole(u.tenantId, 'manager')).filter((id) => managerUsers.has(id)), type: 'salary.review', title: `Pay review open: ${b.name}`, body: 'Recommend increases for your team', link: '/compensation-review', entityType: 'comp_review', entityId: c.id })
    return c
  },

  // A manager's view: their direct reports with their own recommendations, and team totals only
  async myTeam(u: AccessUser, cycleId: string) {
    const c = await loadCycle(u, cycleId)
    const team = await directReports(u)
    if (!team.length) throw new AppError('You have no direct reports to review', 403)
    const [pay, recs] = await Promise.all([contracts(u.tenantId, team.map((t) => t.id)), prisma.compRecommendation.findMany({ where: { cycleId, employeeId: { in: team.map((t) => t.id) } } })])
    const eligible = team.filter((t) => pay.has(t.id))
    const totalCtc = eligible.reduce((a, t) => a + pay.get(t.id)!.ctc, 0)
    const budget = (totalCtc * c.budgetPercent) / 100
    const used = recs.reduce((a, r) => a + ((pay.get(r.employeeId)?.ctc ?? 0) * r.increasePercent) / 100, 0)
    const show = eligible.length >= MIN_GROUP
    // How much of the budget is used depends on the rows the manager types, so it is shown only once at least MIN_GROUP people have a recommendation:
    // otherwise one recommendation would give away that person's pay (used = pay x percent)
    const enough = show && recs.filter((r) => pay.has(r.employeeId)).length >= MIN_GROUP
    return {
      cycle: { id: c.id, name: c.name, effectiveFrom: ymd(c.effectiveFrom), budgetPercent: c.budgetPercent, status: c.status },
      people: team.map((t) => { const r = recs.find((x) => x.employeeId === t.id); return { employeeId: t.id, name: `${t.firstName} ${t.lastName}`, employeeCode: t.employeeCode, eligible: pay.has(t.id), increasePercent: r?.increasePercent ?? null, note: r?.note ?? null, status: r?.status ?? null } }),
      totals: {
        headcount: eligible.length,
        // Budget used as a share of the budget is safe to show at any size; amounts only for groups of MIN_GROUP or more
        usedOfBudgetPercent: enough ? (budget > 0 ? round2((used / budget) * 100) : 0) : null,
        overBudget: enough ? used > budget + 0.005 : false,
        currency: pay.get(eligible[0]?.id)?.currency ?? null,
        totalAnnualCtc: show ? round2(totalCtc) : null,
        budget: show ? round2(budget) : null,
        used: enough ? round2(used) : null,
        needMoreRecommendations: show && !enough,
        hiddenBecauseSmallTeam: !show,
      },
    }
  },
  async recommend(u: AccessUser, cycleId: string, b: z.infer<typeof RecommendBody>) {
    const c = await loadCycle(u, cycleId)
    if (c.status !== 'open') throw new AppError('This review is closed', 400)
    const team = new Set((await directReports(u)).map((t) => t.id))
    for (const i of b.items) if (!team.has(i.employeeId)) throw new AppError('You can recommend only for your direct reports', 403)
    for (const i of b.items) {
      const existing = await prisma.compRecommendation.findUnique({ where: { cycleId_employeeId: { cycleId, employeeId: i.employeeId } } })
      if (existing && existing.status !== 'recommended') throw new AppError('Payroll has already decided one of these', 400)
      await prisma.compRecommendation.upsert({
        where: { cycleId_employeeId: { cycleId, employeeId: i.employeeId } },
        create: { tenantId: u.tenantId, cycleId, employeeId: i.employeeId, managerEmployeeId: u.employeeId!, increasePercent: i.increasePercent, note: i.note ?? null },
        update: { increasePercent: i.increasePercent, note: i.note ?? null, managerEmployeeId: u.employeeId! },
      })
    }
    await prisma.auditLog.create({ data: { tenantId: u.tenantId, userId: u.userId, action: 'COMP_RECOMMENDED', entityType: 'comp_review', entityId: cycleId, newValue: { count: b.items.length } } })
    return this.myTeam(u, cycleId)
  },

  // Payroll's view: every recommendation with current and proposed pay, and each manager's budget
  async review(u: AccessUser, cycleId: string) {
    if (!isPayroll(u)) throw new AppError('Only Payroll admins see recommendations', 403)
    const c = await loadCycle(u, cycleId)
    const recs = await prisma.compRecommendation.findMany({ where: { cycleId }, orderBy: { createdAt: 'asc' } })
    const ids = [...new Set(recs.flatMap((r) => [r.employeeId, r.managerEmployeeId]))]
    const emps = await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, employeeCode: true } })
    const nm = new Map(emps.map((e) => [e.id, `${e.firstName} ${e.lastName}`]))
    const pay = await contracts(u.tenantId, recs.map((r) => r.employeeId))
    const managers = [...new Set(recs.map((r) => r.managerEmployeeId))]
    const budgets = await Promise.all(managers.map(async (m) => {
      const team = await prisma.employee.findMany({ where: { tenantId: u.tenantId, managerId: m, active: true }, select: { id: true } })
      const tp = await contracts(u.tenantId, team.map((t) => t.id))
      const total = [...tp.values()].reduce((a, p) => a + p.ctc, 0)
      const used = recs.filter((r) => r.managerEmployeeId === m && r.status !== 'rejected').reduce((a, r) => a + ((pay.get(r.employeeId)?.ctc ?? 0) * r.increasePercent) / 100, 0)
      return { manager: nm.get(m) ?? null, managerEmployeeId: m, budget: round2((total * c.budgetPercent) / 100), used: round2(used) }
    }))
    return {
      cycle: { id: c.id, name: c.name, effectiveFrom: ymd(c.effectiveFrom), budgetPercent: c.budgetPercent, status: c.status },
      budgets,
      recommendations: recs.map((r) => {
        const p = pay.get(r.employeeId)
        return { id: r.id, employeeId: r.employeeId, employee: nm.get(r.employeeId) ?? null, manager: nm.get(r.managerEmployeeId) ?? null, increasePercent: r.increasePercent, note: r.note, status: r.status, currency: p?.currency ?? null, currentCtc: p?.ctc ?? null, proposedCtc: p ? round2(p.ctc * (1 + r.increasePercent / 100)) : null, revisionId: r.revisionId }
      }),
    }
  },
  async decide(u: AccessUser, id: string, approve: boolean, overrideReason?: string) {
    if (!isPayroll(u)) throw new AppError('Only Payroll admins decide recommendations', 403)
    const r = await prisma.compRecommendation.findFirst({ where: { id, tenantId: u.tenantId } })
    if (!r) throw new AppError('Recommendation not found', 404)
    if (r.employeeId === u.employeeId) throw new AppError('You cannot decide your own pay', 403)
    const cycle = await prisma.compReviewCycle.findFirst({ where: { id: r.cycleId, tenantId: u.tenantId } })
    if (!cycle) throw new AppError('Review cycle not found', 404)
    if (cycle.status === 'closed') throw new AppError('This review is closed', 400)
    let overBy = 0
    if (approve) {
      // the manager's team budget: what is already approved plus this one must stay within it, unless Payroll gives a reason
      const team = await prisma.employee.findMany({ where: { tenantId: u.tenantId, managerId: r.managerEmployeeId, active: true }, select: { id: true } })
      const tp = await contracts(u.tenantId, team.map((t) => t.id))
      const budget = ([...tp.values()].reduce((a, p) => a + p.ctc, 0) * cycle.budgetPercent) / 100
      const others = await prisma.compRecommendation.findMany({ where: { cycleId: r.cycleId, managerEmployeeId: r.managerEmployeeId, status: { in: ['approved', 'applied'] }, id: { not: r.id } } })
      const used = others.reduce((a, o) => a + ((tp.get(o.employeeId)?.ctc ?? 0) * o.increasePercent) / 100, 0) + ((tp.get(r.employeeId)?.ctc ?? 0) * r.increasePercent) / 100
      overBy = round2(used - budget)
      if (overBy > 0.005 && !overrideReason) throw new AppError(`Approving this takes the team over its budget by ${overBy}. Give a reason to approve it anyway.`, 409)
    }
    const done = await prisma.compRecommendation.updateMany({ where: { id, status: { in: ['recommended', 'approved', 'rejected'] } }, data: { status: approve ? 'approved' : 'rejected', decidedBy: u.userId } })
    if (!done.count) throw new AppError('This recommendation was already applied', 400)
    await audit(u, approve ? 'COMP_RECOMMENDATION_APPROVED' : 'COMP_RECOMMENDATION_REJECTED', r.id, { employeeId: r.employeeId, increasePercent: r.increasePercent, before: r.status, ...(overBy > 0.005 && { overBudgetBy: overBy, overrideReason }) })
    const mgr = await prisma.employee.findUnique({ where: { id: r.managerEmployeeId }, select: { userId: true } })
    const emp = await prisma.employee.findUnique({ where: { id: r.employeeId }, select: { firstName: true, lastName: true } })
    if (mgr?.userId) await notify({ tenantId: u.tenantId, userIds: [mgr.userId], type: 'salary.review', title: `Your recommendation for ${emp?.firstName} ${emp?.lastName} was ${approve ? 'approved' : 'not approved'}`, body: approve ? 'Payroll will apply it, and a second Payroll admin approves it before it takes effect.' : 'Speak to Payroll if you want to know why.', link: '/compensation-review', entityType: 'comp_review', entityId: r.cycleId })
    return { status: approve ? 'approved' : 'rejected', overBudgetBy: overBy > 0.005 ? overBy : 0 }
  },
  // Approved recommendations become salary revisions (pending: a second Payroll admin approves each). Anyone who cannot be applied is listed by name with the reason.
  async apply(u: AccessUser, cycleId: string) {
    if (!isPayroll(u)) throw new AppError('Only Payroll admins apply a review', 403)
    const c = await loadCycle(u, cycleId)
    if (c.status === 'closed') throw new AppError('This review is closed', 400)
    const recs = await prisma.compRecommendation.findMany({ where: { cycleId, status: 'approved' } })
    if (!recs.length) throw new AppError('Approve at least one recommendation first', 400)
    const pay = await contracts(u.tenantId, recs.map((r) => r.employeeId))
    const parts = await partsOf(u.tenantId, recs.map((r) => r.employeeId))
    const names = new Map((await prisma.employee.findMany({ where: { id: { in: recs.map((r) => r.employeeId) } }, select: { id: true, firstName: true, lastName: true } })).map((e: any) => [e.id, `${e.firstName} ${e.lastName}`]))
    const out = { revisions: 0, skipped: [] as { employeeId: string; name: string; reason: string }[] }
    for (const r of recs) {
      const p = pay.get(r.employeeId), name = names.get(r.employeeId) ?? r.employeeId
      if (!p) { out.skipped.push({ employeeId: r.employeeId, name, reason: 'No running contract (they may have left)' }); continue }
      if (r.employeeId === u.employeeId) { out.skipped.push({ employeeId: r.employeeId, name, reason: 'This is your own pay: another Payroll admin must apply it' }); continue }
      try {
        const mine = parts.get(r.employeeId)
        const rev = await revisionService.create(u, { employeeId: r.employeeId, newCtcAnnual: round2(p.ctc * (1 + r.increasePercent / 100)), newWageMonthly: round2(p.wage * (1 + r.increasePercent / 100)), effectiveFrom: ymd(c.effectiveFrom), ...(mine && { components: scaleParts(mine, r.increasePercent) }), reason: `${c.name}: ${r.increasePercent}% increase` })
        await prisma.compRecommendation.update({ where: { id: r.id }, data: { status: 'applied', revisionId: rev.id } })
        out.revisions++
      } catch (e: any) { out.skipped.push({ employeeId: r.employeeId, name, reason: e?.message || 'Could not be applied' }) }
    }
    // the review is finished only when nobody was left out: otherwise it stays open so the rest can be fixed and applied again
    if (!out.skipped.length) await prisma.compReviewCycle.update({ where: { id: c.id }, data: { status: 'applied' } })
    await audit(u, 'COMP_REVIEW_APPLIED', c.id, { revisions: out.revisions, skipped: out.skipped.length })
    return out
  },
  async close(u: AccessUser, cycleId: string) {
    if (!isPayroll(u)) throw new AppError('Only Payroll admins close a review', 403)
    await loadCycle(u, cycleId)
    await prisma.compReviewCycle.update({ where: { id: cycleId }, data: { status: 'closed' } })
    await audit(u, 'COMP_REVIEW_CLOSED', cycleId, {})
    return { status: 'closed' }
  },

  // A manager's team cost: everyone below them, as totals only (hidden under MIN_GROUP people)
  async teamCost(u: AccessUser) {
    if (!u.employeeId || !u.roleIds.includes('manager')) throw new AppError('Only managers see team cost', 403)
    const ids = await getReportingSubtreeIds(u.employeeId, u.tenantId)
    const pay = await contracts(u.tenantId, ids)
    const people = [...pay.values()]
    const latest = await prisma.payrollCycle.findFirst({ where: { tenantId: u.tenantId, status: { in: ['approved', 'disbursed'] } }, orderBy: { payPeriodStart: 'desc' }, select: { id: true, payPeriodStart: true } })
    const show = people.length >= MIN_GROUP
    const gross0 = latest && show ? await prisma.payslip.aggregate({ where: { payrollCycleId: latest.id, employeeId: { in: ids } }, _sum: { grossEarnings: true, netPay: true }, _count: true }) : null
    const gross = gross0 && gross0._count >= MIN_GROUP ? gross0 : null // the payslip count, not the contract count, decides whether a total is safe to show
    return {
      headcount: ids.length, withContract: people.length, currency: people[0]?.currency ?? null, hiddenBecauseSmallTeam: !show, minGroup: MIN_GROUP,
      annualCtc: show ? round2(people.reduce((a, p) => a + p.ctc, 0)) : null,
      monthlyWages: show ? round2(people.reduce((a, p) => a + p.wage, 0)) : null,
      lastPayroll: gross && latest ? { month: ymd(latest.payPeriodStart).slice(0, 7), gross: round2(Number(gross._sum.grossEarnings ?? 0)), people: gross._count } : null,
    }
  },
}
