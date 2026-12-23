import { Router } from 'express'
import { AppError } from '../../shared/utils/AppError'
import { setupStatus } from './setup.service'
import { z } from 'zod'
import { authenticate } from '../../middleware/auth.middleware'
import { requireRoles } from '../../middleware/rbac.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { companyService } from './company.service'
import { APP_KEYS } from './company.catalog'
import { FEATURES, PLANS } from './plans.catalog'
import { entityService, EntityBody } from './entities.service'

const isTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false } }
// Logos are small images kept inline as data URLs (resized to 256px by the browser before upload)
const logo = z.string().max(400_000, 'Logo is too large; use an image under 300 KB').regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Logo must be a PNG, JPEG or WebP image')

export const UpdateCompanySchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(80).optional(),
    legalName: z.string().trim().max(120).nullable().optional(),
    industry: z.string().trim().max(60).nullable().optional(),
    companySize: z.enum(['1-10', '11-50', '51-200', '201-1000', '1000+']).nullable().optional(),
    primaryCountry: z.string().length(2).toUpperCase().optional(),
    baseCurrency: z.string().length(3).toUpperCase().optional(),
    timezone: z.string().refine(isTimeZone, 'Unknown time zone').optional(),
    fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
    logoUrl: logo.nullable().optional(),
    employeeCodePrefix: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9-]{0,9}$/, 'Start with a letter; letters, digits and - only, up to 10').optional(),
    employeeCodeDigits: z.number().int().min(3).max(8).optional(),
    // address and contacts (shown on payslips) and the menu items the company does not want to see (paths such as /community)
    address: z.string().trim().max(240).nullable().optional(),
    poBox: z.string().trim().max(40).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    mobile: z.string().trim().max(40).nullable().optional(),
    contactEmail: z.string().trim().toLowerCase().email().max(120).nullable().optional(),
    website: z.string().trim().max(120).nullable().optional(),
    payrollRounding: z.enum(['none', 'whole', 'net']).optional(),
    payrollApprovals: z.enum(['one', 'two']).optional(),
    attendanceStartsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
    hiddenNav: z.array(z.string().regex(/^\/[a-z0-9/-]{1,40}$/)).max(40).optional(),
  }).strict(),
})

export const SetModulesSchema = z.object({ body: z.object({ modules: z.array(z.enum(APP_KEYS)).max(APP_KEYS.length) }).strict() })

export const companyRouter = Router()
companyRouter.use(authenticate)

// Legal entities (group companies): everyone may list them; HR / System admins manage them
companyRouter.get('/entities', asyncHandler(async (req, res) => { res.json({ success: true, data: await entityService.list(req.user!) }) }))
companyRouter.post('/entities', requireRoles('system_admin', 'hr_admin'), validate(z.object({ body: EntityBody })), asyncHandler(async (req, res) => { res.status(201).json({ success: true, data: await entityService.save(req.user!, null, req.body) }) }))
companyRouter.put('/entities/:id', requireRoles('system_admin', 'hr_admin'), validate(z.object({ params: z.object({ id: z.string().uuid() }), body: EntityBody })), asyncHandler(async (req, res) => { res.json({ success: true, data: await entityService.save(req.user!, String(req.params.id), req.body) }) }))

// Everyone in the company can read its profile (name, logo, installed apps); admins change it
companyRouter.get('/', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await companyService.get(req.user!.tenantId) })
}))

const admins = requireRoles('system_admin', 'hr_admin')
companyRouter.patch('/', admins, validate(UpdateCompanySchema), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await companyService.update(req.user!.tenantId, req.user!.userId, req.body) })
}))
companyRouter.get('/setup-status', requireRoles('system_admin', 'hr_admin', 'payroll_admin'), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await setupStatus(req.user!.tenantId) })
}))
companyRouter.put('/modules', requireRoles('system_admin'), validate(SetModulesSchema), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await companyService.setModules(req.user!.tenantId, req.user!.userId, req.body.modules) })
}))
companyRouter.get('/plans', asyncHandler(async (_req, res) => { res.json({ success: true, data: { plans: PLANS, features: FEATURES } }) }))
// Billing is not built, so a company cannot change its own plan: MarichiHR does it (scripts/set-plan.ts). Only tests may allow it, never in production.
const planSelfChange = (_req: any, _res: any, next: any) => (process.env.PLAN_SELF_CHANGE === 'true' && process.env.NODE_ENV !== 'production' ? next() : next(new AppError('Your plan is changed by MarichiHR. Contact us and we will update it.', 403, 'PLAN_MANAGED_BY_MARICHI')))
companyRouter.put('/plan', planSelfChange, requireRoles('system_admin'), validate(z.object({ body: z.object({ plan: z.string(), addons: z.array(z.string()).default([]) }).strict() })), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await companyService.setPlan(req.user!.tenantId, req.user!.userId, req.body.plan, req.body.addons) })
}))
companyRouter.put('/security', requireRoles('system_admin'), validate(z.object({ body: z.object({ requireMfaForAdmins: z.boolean() }).strict() })), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (companyService as any).setSecurity(req.user!.tenantId, req.user!.userId, req.body.requireMfaForAdmins) })
}))
companyRouter.post('/onboarding/complete', admins, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await companyService.completeOnboarding(req.user!.tenantId) })
}))
