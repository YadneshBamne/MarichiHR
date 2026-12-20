import { Router } from 'express'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'

// The company's expense rules that are not categories or rates (MongoDB API only): how old a claim may be.
export const expensePolicyRouter = Router()
const tenants = () => mongoose.connection.collection('tenants')
const can = (req: any) => { if (!req.user.roleIds.some((r: string) => ['payroll_admin', 'hr_admin', 'system_admin'].includes(r))) throw new AppError('Only Payroll, HR or System admins can change the expense rules', 403) }

expensePolicyRouter.get('/config/policy', asyncHandler(async (req, res) => {
  can(req)
  const t: any = await tenants().findOne({ _id: req.user!.tenantId } as any, { projection: { expenseMaxAgeDays: 1 } })
  res.json({ success: true, data: { maxAgeDays: t?.expenseMaxAgeDays ?? 90 } })
}))
expensePolicyRouter.put('/config/policy', validate(z.object({ body: z.object({ maxAgeDays: z.number().int().min(0).max(730) }).strict() })), asyncHandler(async (req, res) => {
  can(req)
  const { tenantId, userId } = req.user!
  await tenants().updateOne({ _id: tenantId } as any, { $set: { expenseMaxAgeDays: req.body.maxAgeDays } })
  await mongoose.connection.collection('audit_logs').insertOne({ _id: crypto.randomUUID(), tenantId, userId, action: 'EXPENSE_POLICY_CHANGED', entityType: 'tenant', entityId: tenantId, newValue: { maxAgeDays: req.body.maxAgeDays }, createdAt: new Date() } as any)
  res.json({ success: true, data: { maxAgeDays: req.body.maxAgeDays } })
}))
