import { z } from 'zod'
import { Router } from 'express'
import { starterFor, createStarterStructure } from './starter.service'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { prisma } from '../../infrastructure/database/prisma'
import { authenticate } from '../../middleware/auth.middleware'
import { requirePermission, requireRoles } from '../../middleware/rbac.middleware'
import { validate } from '../../middleware/validate.middleware'
import { salaryController } from './salary.controller'
import { flexiService, FlexiConfigBody, FlexiChoiceBody } from '../payroll/payroll-extras.service'
import {
  UpdateSalaryRuleSchema, UpdateGradeBandSchema, LinkStructureSchema, CreateStructureTypeSchema, UpdateStructureTypeSchema,
  CreateStructureSchema, UpdateStructureSchema, CreateSalaryRuleSchema, CheckRuleSchema, CreateGradeBandSchema, CreateInputTypeSchema,
} from './salary.schema'

export const salaryRouter = Router()

salaryRouter.use(authenticate)

// Every change to how people are paid is written to the audit log: who, what and when (the pay figures inside are hidden from HR when they read it)
salaryRouter.use((req, res, next) => {
  if (req.method === 'GET' || /\/check$/.test(req.path)) return next()
  res.on('finish', () => {
    if (res.statusCode >= 300 || !req.user) return
    const short = (v: any): any => (typeof v === 'string' ? v.slice(0, 200) : Array.isArray(v) ? v.slice(0, 20).map(short) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, short(x)])) : v)
    void prisma.auditLog.create({ data: { tenantId: req.user.tenantId, userId: req.user.userId, action: `SALARY_SETUP_${req.method}`, entityType: 'salary_setup', entityId: (req.originalUrl.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i) ?? [req.baseUrl])[0], newValue: { path: req.originalUrl.split('?')[0].replace('/api/v1/salary', ''), changes: short(req.body ?? {}) } } }).catch(() => {})
  })
  next()
})

// Pay structures, formulas and grade bands are for payroll staff only
const salaryStaff = requireRoles('payroll_admin', 'compliance_officer')

salaryRouter.get('/rule-categories', salaryStaff, salaryController.listRuleCategories)

salaryRouter.get('/structure-types', requirePermission('salary:read'), salaryStaff, salaryController.listStructureTypes)
salaryRouter.post('/structure-types', requirePermission('salary:write'), validate(CreateStructureTypeSchema), salaryController.createStructureType)
salaryRouter.patch('/structure-types/:id', requirePermission('salary:write'), validate(UpdateStructureTypeSchema), salaryController.updateStructureType)

salaryRouter.get('/structures', requirePermission('salary:read'), salaryStaff, salaryController.listStructures)
// Ready-made structure for the company's country (preview, then create in one click)
salaryRouter.get('/structures/starter', requirePermission('salary:read'), salaryStaff, asyncHandler(async (req, res) => {
  const t = await prisma.tenant.findUnique({ where: { id: req.user!.tenantId }, select: { primaryCountry: true } })
  res.json({ success: true, data: starterFor(t?.primaryCountry) })
}))
salaryRouter.post('/structures/starter', requirePermission('salary:write'), asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: await createStarterStructure(req.user!.tenantId, req.user!.userId, req.body?.kind === 'contractor' ? 'contractor' : 'employee') })
}))
salaryRouter.get('/structures/:id', requirePermission('salary:read'), salaryStaff, salaryController.getStructureById)
salaryRouter.post('/structures', requirePermission('salary:write'), validate(CreateStructureSchema), salaryController.createStructure)
salaryRouter.patch('/structures/:id', requirePermission('salary:write'), validate(UpdateStructureSchema), salaryController.updateStructure)

salaryRouter.post('/rules', requirePermission('salary:write'), validate(CreateSalaryRuleSchema), salaryController.createRule)
salaryRouter.post('/rules/check', requirePermission('salary:write'), validate(CheckRuleSchema), salaryController.checkRule)
salaryRouter.patch('/rules/:id', requirePermission('salary:write'), validate(UpdateSalaryRuleSchema), salaryController.updateRule)
salaryRouter.delete('/rules/:id', requirePermission('salary:write'), salaryController.deleteRule)

salaryRouter.get('/grade-bands', requirePermission('salary:read'), salaryStaff, salaryController.listGradeBands)
salaryRouter.post('/grade-bands', requirePermission('salary:write'), validate(CreateGradeBandSchema), salaryController.createGradeBand)
salaryRouter.patch('/grade-bands/:id', requirePermission('salary:write'), validate(UpdateGradeBandSchema), salaryController.updateGradeBand)

salaryRouter.get('/input-types', requirePermission('salary:read'), salaryStaff, salaryController.listInputTypes)
salaryRouter.post('/input-types', requirePermission('salary:write'), validate(CreateInputTypeSchema), salaryController.createInputType)

salaryRouter.get('/contracts', requirePermission('salary:read'), salaryStaff, salaryController.listContracts)
salaryRouter.post('/contracts/:contractId/link-structure', requirePermission('salary:write'), validate(LinkStructureSchema), salaryController.linkContractToStructure)

// ─── Flexi-basket ───────────────────────────────────────────────
const fid = z.object({ id: z.string().uuid() })
salaryRouter.put('/structures/:id/flexi', requirePermission('salary:write'), validate(z.object({ params: fid, body: FlexiConfigBody })), asyncHandler(async (req, res) => { res.json({ success: true, data: await flexiService.configure(req.user!, String(req.params.id), req.body) }) }))
salaryRouter.get('/flexi/mine', asyncHandler(async (req, res) => { res.json({ success: true, data: await flexiService.mine(req.user!) }) }))
salaryRouter.put('/flexi/mine', validate(z.object({ body: FlexiChoiceBody })), asyncHandler(async (req, res) => { res.json({ success: true, data: await flexiService.choose(req.user!, req.body) }) }))
salaryRouter.get('/flexi', asyncHandler(async (req, res) => { res.json({ success: true, data: await flexiService.pending(req.user!) }) }))
salaryRouter.post('/flexi/:id/decide', validate(z.object({ params: fid, body: z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() }).strict() })), asyncHandler(async (req, res) => { res.json({ success: true, data: await flexiService.decide(req.user!, String(req.params.id), req.body.approve, req.body.note) }) }))
