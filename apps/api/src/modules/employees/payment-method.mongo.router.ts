import { Router } from 'express'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { requirePermission } from '../../middleware/rbac.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { encryptField, decryptField, last4 } from '../../shared/utils/crypto'
import { notify, userIdsWithRole } from '../../infrastructure/notifications/notify'

// How each person is paid: into a bank account, to a mobile money wallet, or in cash (MongoDB API). Mobile money details are handled like bank
// details: the number is stored encrypted and only its last four digits are shown, a change tells the person and the Payroll admins, and a
// Payroll admin who did NOT enter the details has to check them before they are used in a payment file.
export const paymentMethodRouter = Router()
const col = (n: string) => mongoose.connection.collection(n)
const idp = z.object({ id: z.string().uuid() })
export const MOMO_NETWORKS: Record<string, string> = { mtn: 'MTN MoMo', airtel: 'Airtel Money', zamtel: 'Zamtel Kwacha', other: 'Other mobile money' }
const digits = (s: string) => s.replace(/[\s()+-]/g, '')

const Body = z.object({
  method: z.enum(['bank', 'mobile_money', 'cash']),
  network: z.enum(['mtn', 'airtel', 'zamtel', 'other']).optional(),
  number: z.string().trim().min(7).max(20).optional(),
}).strict()

async function loadEmp(tenantId: string, id: string) {
  const e: any = await col('employees').findOne({ _id: id, tenantId } as any)
  if (!e) throw new AppError('Employee not found', 404)
  if (!e.active) throw new AppError('This person is archived. Reinstate them before changing how they are paid.', 400)
  return e
}

// Change the payment method (and, for mobile money, the network and number). HR or a Payroll admin; a Payroll admin then has someone else check it.
paymentMethodRouter.patch('/:id/payment', requirePermission('employees:write'), validate(z.object({ params: idp, body: Body })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const e = await loadEmp(tenantId, String(req.params.id))
  const b = req.body
  const set: Record<string, unknown> = { payMethod: b.method, updatedAt: new Date() }
  let detail: Record<string, unknown> = { method: b.method }
  if (b.method === 'mobile_money') {
    const num = digits(b.number ?? '')
    if (!b.network) throw new AppError('Choose the mobile money network', 400)
    if (!/^\d{9,13}$/.test(num)) throw new AppError('The mobile money number must be 9 to 13 digits, for example 0971234567 or 260971234567', 400)
    Object.assign(set, { momoNetwork: b.network, momoNumber: encryptField(num), momoLast4: last4(num), momoVerified: false, momoVerifiedBy: null, momoVerifiedAt: null, momoCheckedAgainst: null, momoCheckNote: null, momoEnteredBy: userId })
    detail = { method: b.method, network: b.network, last4: last4(num) }
  }
  await col('employees').updateOne({ _id: e._id, tenantId } as any, { $set: set })
  await col('audit_logs').insertOne({ _id: crypto.randomUUID() as any, tenantId, userId, action: 'PAYMENT_METHOD_CHANGED', entityType: 'employee', entityId: e._id, newValue: detail, createdAt: new Date() })
  // someone other than the person changed where their pay goes: tell them and the Payroll admins
  const person: any = await col('users').findOne({ _id: e.userId } as any, { projection: { _id: 1 } })
  const payroll = await userIdsWithRole(tenantId, 'payroll_admin')
  const to = [...new Set([...(person && e.userId !== userId ? [e.userId] : []), ...payroll.filter((x) => x !== userId)])]
  if (to.length) await notify({ tenantId, userIds: to, type: 'payroll.payment_changed', title: 'Payment details changed', body: `How ${e.firstName} ${e.lastName} is paid was changed (${b.method === 'mobile_money' ? 'mobile money' : b.method === 'cash' ? 'cash' : 'bank'}). If this is not expected, tell HR or Payroll.`, link: `/employees/${e._id}`, entityType: 'employee', entityId: e._id })
  res.json({ success: true, data: { method: b.method, ...(b.method === 'mobile_money' && { network: b.network, last4: set.momoLast4 }), verified: b.method !== 'mobile_money' ? undefined : false } })
}))

// A different Payroll admin checks the mobile money details against something (a message, a SIM registration, a form)
const CheckBody = z.object({ checkedAgainst: z.string().trim().min(2).max(120).optional(), note: z.string().trim().max(300).optional() }).strict()
paymentMethodRouter.post('/:id/payment/verify', requirePermission('payroll:disburse'), validate(z.object({ params: idp, body: CheckBody })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const e = await loadEmp(tenantId, String(req.params.id))
  if (e.payMethod !== 'mobile_money' || !e.momoNumber) throw new AppError('This person has no mobile money details to check', 400)
  if (e.momoEnteredBy === userId) throw new AppError('Mobile money details must be checked by a different person than the one who entered them', 403)
  if (e.userId === userId) throw new AppError('You cannot check your own payment details', 403)
  await col('employees').updateOne({ _id: e._id, tenantId } as any, { $set: { momoVerified: true, momoVerifiedBy: userId, momoVerifiedAt: new Date(), momoCheckedAgainst: req.body.checkedAgainst ?? null, momoCheckNote: req.body.note ?? null } })
  await col('audit_logs').insertOne({ _id: crypto.randomUUID() as any, tenantId, userId, action: 'PAYMENT_DETAILS_VERIFIED', entityType: 'employee', entityId: e._id, newValue: { method: 'mobile_money', network: e.momoNetwork, checkedAgainst: req.body.checkedAgainst ?? 'not recorded' }, createdAt: new Date() })
  res.json({ success: true, data: { verified: true } })
}))
paymentMethodRouter.post('/payment/verify-all', requirePermission('payroll:disburse'), validate(z.object({ body: CheckBody })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const rows: any[] = await col('employees').find({ tenantId, active: true, payMethod: 'mobile_money', momoNumber: { $ne: null }, momoVerified: { $ne: true } } as any).project({ _id: 1, userId: 1, momoEnteredBy: 1 }).toArray()
  const ok = rows.filter((r) => r.momoEnteredBy !== userId && r.userId !== userId)
  if (ok.length) {
    await col('employees').updateMany({ tenantId, _id: { $in: ok.map((r) => r._id) } } as any, { $set: { momoVerified: true, momoVerifiedBy: userId, momoVerifiedAt: new Date(), momoCheckedAgainst: req.body.checkedAgainst ?? null, momoCheckNote: req.body.note ?? null } })
    await col('audit_logs').insertMany(ok.map((r) => ({ _id: crypto.randomUUID() as any, tenantId, userId, action: 'PAYMENT_DETAILS_VERIFIED', entityType: 'employee', entityId: r._id, newValue: { method: 'mobile_money', checkedAgainst: req.body.checkedAgainst ?? 'not recorded', bulk: true }, createdAt: new Date() })))
  }
  res.json({ success: true, data: { verified: ok.length, skipped: rows.length - ok.length } })
}))

// The company's payment picture: how many people use each method, and who still needs details or a check
paymentMethodRouter.get('/payment/summary', requirePermission('payroll:disburse'), asyncHandler(async (req, res) => {
  const { tenantId } = req.user!
  const emps: any[] = await col('employees').find({ tenantId, active: true, employmentStatus: { $ne: 'terminated' } } as any).project({ payMethod: 1, bankName: 1, bankAccountNo: 1, bankVerified: 1, momoNumber: 1, momoVerified: 1, firstName: 1, lastName: 1, employeeCode: 1 }).toArray()
  const by = { bank: 0, mobile_money: 0, cash: 0 } as Record<string, number>
  let needsDetails = 0, needsCheck = 0
  for (const e of emps) {
    const m = e.payMethod === 'mobile_money' ? 'mobile_money' : e.payMethod === 'cash' ? 'cash' : 'bank'
    by[m]++
    if (m === 'bank') { if (!e.bankName || !e.bankAccountNo) needsDetails++; else if (!e.bankVerified) needsCheck++ }
    if (m === 'mobile_money') { if (!e.momoNumber) needsDetails++; else if (!e.momoVerified) needsCheck++ }
  }
  res.json({ success: true, data: { people: emps.length, bank: by.bank, mobileMoney: by.mobile_money, cash: by.cash, needsDetails, needsCheck, networks: MOMO_NETWORKS } })
}))
