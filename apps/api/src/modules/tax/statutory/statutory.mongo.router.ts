import { Router } from 'express'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { authenticate } from '../../../middleware/auth.middleware'
import { validate } from '../../../middleware/validate.middleware'
import { asyncHandler } from '../../../shared/utils/asyncHandler'
import { AppError } from '../../../shared/utils/AppError'
import { decryptField } from '../../../shared/utils/crypto'
import { AuditLog, Employee, Payslip, PayrollCycle, Tenant } from '../../../infrastructure/mongo/mongo'
import { BUILDERS, builderFor, StatutoryInput, StatutoryRow } from './index'
import { dueOn, daysLeft } from './statutory-due'

// The files each authority's portal takes (NAPSA, NHIMA, ZRA, KRA, Nigeria), built from a run's payslips, and the record that someone filed them
// with the authority's reference number. MongoDB API only. Payroll and Compliance staff only: the files carry national ID numbers and pay.
export const statutoryRouter = Router()

statutoryRouter.use(authenticate)
statutoryRouter.use((req, _res, next) => { if (!req.user!.roleIds.some((r: string) => ['payroll_admin', 'compliance_officer'].includes(r))) return next(new AppError('Only Payroll or Compliance staff can use statutory files', 403)); next() })

const col = (n: string) => mongoose.connection.collection(n)
const ok = (res: any, data: unknown) => res.json({ success: true, data })
const idq = z.object({ cycleId: z.string().uuid() })
const sum = (lines: any[], codes: string[]) => lines.filter((l) => codes.includes(l.code)).reduce((s, l) => s + Number(l.amount || 0), 0)
const ymd = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : null)

async function assemble(tenantId: string, cycleId: string): Promise<StatutoryInput> {
  const cycle: any = await PayrollCycle.findOne({ _id: cycleId, tenantId }).lean()
  if (!cycle) throw new AppError('Payroll run not found', 404)
  const t: any = await Tenant.findById(tenantId).lean()
  const slips: any[] = await Payslip.find({ payrollCycleId: cycleId }).lean()
  const emps = new Map<string, any>(((await Employee.find({ _id: { $in: slips.map((s) => s.employeeId) } }).lean()) as any[]).map((e) => [e._id, e]))
  // identity numbers are kept encrypted; they are read here only to put them in the file the authority asks for
  const ids: any[] = await col('employee_identities').find({ tenantId, employeeId: { $in: [...emps.keys()] } } as any).toArray()
  const idOf = (empId: string, re: RegExp) => { const r = ids.find((x) => x.employeeId === empId && re.test(String(x.documentType))); try { return r ? decryptField(r.numberEnc) : null } catch { return null } }
  const en = t?.employerNumbers ?? {}
  const rows: StatutoryRow[] = slips.map((p) => {
    const e = emps.get(p.employeeId) ?? {}, L = p.lines ?? []
    const napsaEmployee = sum(L, ['NAPSA_EMP']), nhimaEmployee = sum(L, ['NHIMA_EMP'])
    return {
      employeeCode: e.employeeCode ?? '', firstName: e.firstName ?? '', lastName: e.lastName ?? '', nrc: idOf(p.employeeId, /nrc|national/i), ssn: idOf(p.employeeId, /napsa|ssn|social/i), tpin: idOf(p.employeeId, /tpin|tax|pin/i),
      dob: ymd(e.dateOfBirth), hireDate: ymd(e.hireDate), basic: sum(L, ['BASIC']), gross: p.grossEarnings, taxable: Math.max(0, p.grossEarnings - napsaEmployee),
      paye: L.filter((l: any) => l.category === 'TAX').reduce((s: number, l: any) => s + Number(l.amount || 0), 0), napsaEmployee, napsaEmployer: sum(L, ['NAPSA_EMPLOYER']), nhimaEmployee, nhimaEmployer: sum(L, ['NHIMA_EMPLOYER']),
      otherDeductions: Math.max(0, p.totalDeductions - napsaEmployee - nhimaEmployee - L.filter((l: any) => l.category === 'TAX').reduce((s: number, l: any) => s + Number(l.amount || 0), 0)), net: p.netPay,
    }
  }).sort((a, b) => a.employeeCode.localeCompare(b.employeeCode, undefined, { numeric: true }))
  const start = new Date(cycle.payPeriodStart)
  return { employer: { name: t?.legalName || t?.name || '', tpin: en.tpin ?? null, napsaNumber: en.napsa ?? null, nhimaNumber: en.nhima ?? null, wcfcbNumber: en.wcfcb ?? null, country: t?.primaryCountry || 'ZM' }, period: { year: start.getUTCFullYear(), month: start.getUTCMonth() + 1 }, currency: slips[0]?.currency || t?.baseCurrency || 'ZMW', rows }
}

// The company's own registration numbers with each authority (printed in the files)
const Numbers = z.object({ tpin: z.string().trim().max(30).optional(), napsa: z.string().trim().max(30).optional(), nhima: z.string().trim().max(30).optional(), wcfcb: z.string().trim().max(30).optional() }).strict()
statutoryRouter.get('/employer-numbers', asyncHandler(async (req, res) => { const t: any = await Tenant.findById(req.user!.tenantId).select('employerNumbers').lean(); ok(res, t?.employerNumbers ?? {}) }))
statutoryRouter.put('/employer-numbers', validate(z.object({ body: Numbers })), asyncHandler(async (req, res) => {
  await Tenant.updateOne({ _id: req.user!.tenantId }, { $set: { employerNumbers: req.body } })
  await AuditLog.create({ tenantId: req.user!.tenantId, userId: req.user!.userId, action: 'EMPLOYER_NUMBERS_CHANGED', entityType: 'tenant', entityId: req.user!.tenantId })
  ok(res, req.body)
}))

statutoryRouter.get('/', validate(z.object({ query: idq })), asyncHandler(async (req, res) => {
  const { tenantId } = req.user!
  const cycleId = String(req.query.cycleId)
  const input = await assemble(tenantId, cycleId)
  const filed: any[] = await col('statutory_filings').find({ tenantId, cycleId } as any).toArray()
  const periodEnd = new Date(Date.UTC(input.period.year, input.period.month, 0))
  ok(res, BUILDERS.filter((b) => b.country === input.employer.country || b.country === '*').map((b) => ({
    due: dueOn(periodEnd, b.key).toISOString().slice(0, 10), daysLeft: daysLeft(dueOn(periodEnd, b.key)),
    key: b.key, authority: b.authority, label: b.label, verified: b.verified, source: b.source, notes: b.build(input).notes, problems: b.validate(input),
    filed: (() => { const f = filed.find((x) => x.key === b.key); return f ? { reference: f.reference, filedOn: f.filedOn } : null })(),
  })))
}))
statutoryRouter.get('/:key/file', validate(z.object({ params: z.object({ key: z.string().max(30) }), query: idq })), asyncHandler(async (req, res) => {
  const b = builderFor(String(req.params.key))
  if (!b) throw new AppError('Unknown statutory file', 404)
  const input = await assemble(req.user!.tenantId, String(req.query.cycleId))
  const f = b.build(input)
  await AuditLog.create({ tenantId: req.user!.tenantId, userId: req.user!.userId, action: 'STATUTORY_FILE_DOWNLOADED', entityType: 'payroll_cycle', entityId: String(req.query.cycleId), newValue: { file: b.key, rows: input.rows.length } })
  res.setHeader('Content-Type', `${f.contentType}; charset=utf-8`).setHeader('Content-Disposition', `attachment; filename="${f.filename}"`).send(f.body)
}))
// "I filed it": the authority's own reference is required (the PRD rule: no filing is complete without one)
statutoryRouter.post('/:key/filed', validate(z.object({ params: z.object({ key: z.string().max(30) }), body: z.object({ cycleId: z.string().uuid(), reference: z.string().trim().min(3).max(80) }).strict() })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  if (!req.user!.roleIds.some((r: string) => r === 'payroll_admin' || r === 'compliance_officer')) throw new AppError('Forbidden', 403)
  const b = builderFor(String(req.params.key))
  if (!b) throw new AppError('Unknown statutory file', 404)
  if (!(await PayrollCycle.exists({ _id: req.body.cycleId, tenantId }))) throw new AppError('Payroll run not found', 404)
  await col('statutory_filings').updateOne({ tenantId, cycleId: req.body.cycleId, key: b.key } as any, { $set: { reference: req.body.reference, filedOn: new Date(), filedBy: userId }, $setOnInsert: { _id: crypto.randomUUID() } } as any, { upsert: true })
  await AuditLog.create({ tenantId, userId, action: 'STATUTORY_FILED', entityType: 'payroll_cycle', entityId: req.body.cycleId, newValue: { file: b.key, reference: req.body.reference } })
  ok(res, { filed: true })
}))
