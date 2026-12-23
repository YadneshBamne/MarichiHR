import { creditLeave } from '../leave/credits.service'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { AppError } from '../../shared/utils/AppError'
import { forgetTenantTimezone } from '../../shared/utils/businessDate'
import { forgetTenantModules } from '../../middleware/module.middleware.mongo'
import { authRepository, completeLogin } from '../auth/auth.mongo'
import { bootstrapCompany } from './company.bootstrap.mongo'
import { APP_KEYS } from './company.catalog'
import { PLANS, ADDONABLE, entitlements } from './plans.catalog'
import { sendWelcomeEmail } from '../auth/password-reset.mongo'
import { Tenant, OrgUnit, ResourceCalendar, AuditLog, EmployeeContract, PayrollCycle } from '../../infrastructure/mongo/mongo'

// MongoDB version of company.service.ts: self-serve signup (the whole workspace in one transaction), company profile,
// installed apps and onboarding.
// ponytail: Google sign-up is off on this version, and the leave credit for the founder and the statutory floors on a country
// change are skipped until the leave module is ported.

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 40) || 'company'

async function freeSlug(name: string) {
  const base = slugify(name)
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`
    if (!(await Tenant.exists({ slug }))) return slug
  }
  throw new AppError('Could not reserve a workspace address, try a different company name', 409)
}

const ser = (d: any) => { if (!d) return d; const { _id, ...rest } = d; return { id: _id, ...rest } }

// Work in progress that an app owns: switching the app off would strand it (the data stays, but nobody could finish it)
const LIVE: Record<string, { collection: string; filter: Record<string, unknown>; what: string }> = {
  payroll: { collection: 'payroll_cycles', filter: { status: { $in: ['review', 'approved', 'finance_approved', 'processing'] } }, what: 'a payroll run that is not finished' },
  leave: { collection: 'leave_requests', filter: { status: 'pending' }, what: 'leave requests waiting for a decision' },
  expenses: { collection: 'reimbursement_claims', filter: { status: { $in: ['submitted', 'manager_approved', 'finance_approved'] } }, what: 'expense claims that are not paid yet' },
  exits: { collection: 'employee_exits', filter: { status: { $nin: ['paid', 'cancelled', 'declined', 'completed', 'closed'] } }, what: 'exits that are not finished' },
  attendance: { collection: 'attendance_regularisations', filter: { status: 'pending' }, what: 'attendance corrections waiting for a decision' },
}

async function assertNoLiveWork(tenantId: string, removing: string[]) {
  for (const app of removing) {
    const l = LIVE[app]
    if (!l) continue
    if (await mongoose.connection.collection(l.collection).findOne({ tenantId, ...l.filter } as any, { projection: { _id: 1 } })) throw new AppError(`You cannot switch off ${app} while there is ${l.what}. Finish or cancel it first.`, 409, 'APP_HAS_LIVE_WORK')
  }
}

export function shape(t: any) {
  return {
    id: t.id, name: t.name, slug: t.slug, legalName: t.legalName, industry: t.industry, companySize: t.companySize,
    primaryCountry: t.primaryCountry, baseCurrency: t.baseCurrency, timezone: t.timezone, logoUrl: t.logoUrl, mfaRequiredForAdmins: t.mfaRequiredForAdmins === true,
    fiscalYearStartMonth: new Date(t.fiscalYearStart).getUTCMonth() + 1, modules: t.modules ?? [], ownerUserId: t.ownerUserId,
    plan: entitlements(t.plan, t.addons).plan, addons: t.addons ?? [], entitlements: entitlements(t.plan, t.addons),
    onboardedAt: t.onboardedAt, employeeCodePrefix: t.employeeCodePrefix, employeeCodeDigits: t.employeeCodeDigits,
    address: t.address ?? null, poBox: t.poBox ?? null, phone: t.phone ?? null, mobile: t.mobile ?? null, contactEmail: t.contactEmail ?? null, website: t.website ?? null,
    hiddenNav: t.hiddenNav ?? [], attendanceStartsOn: t.attendanceStartsOn ?? null, payrollRounding: t.payrollRounding === 'whole' ? 'whole' : t.payrollRounding === 'net' ? 'net' : 'none', payrollApprovals: t.payrollApprovals === 'one' ? 'one' : 'two',
  }
}

const load = async (tenantId: string) => {
  const t: any = await Tenant.findById(tenantId).lean()
  if (!t) throw new AppError('Company not found', 404)
  return ser(t)
}

export const companyService = {
  async signup(body: { companyName: string; fullName: string; email?: string; password?: string; googleCode?: string }) {
    if (body.googleCode) throw new AppError('Google sign-up is off. Use your email and a password.', 400)
    const email = body.email!.trim().toLowerCase()
    const [slug, passwordHash] = await Promise.all([freeSlug(body.companyName), bcrypt.hash(body.password!, 12)])
    const { tenantId } = await bootstrapCompany({ companyName: body.companyName.trim(), slug, email, fullName: body.fullName, passwordHash })
    void creditLeave(tenantId).catch((e: any) => console.error('[signup] leave credit failed:', e?.message))
    const [tenant, owner] = await Promise.all([load(tenantId), authRepository.findUserByEmail(email, tenantId)])
    void sendWelcomeEmail(owner!.id, 'owner')
    return { workspace: tenant.slug, ...(await completeLogin(owner!, tenant)) }
  },

  async get(tenantId: string) { return shape(await load(tenantId)) },

  async update(tenantId: string, userId: string, body: Record<string, any>) {
    const before = await load(tenantId)
    // Country and currency set what contracts, payslips and tax are in: once there are contracts or payroll runs they cannot be switched
    if ((body.baseCurrency && body.baseCurrency !== before.baseCurrency) || (body.primaryCountry && body.primaryCountry !== before.primaryCountry)) {
      const used = (await EmployeeContract.exists({ tenantId })) || (await PayrollCycle.exists({ tenantId }))
      if (used) throw new AppError('The country and currency cannot be changed once the company has contracts or payroll runs. Write to MarichiHR if you really need this.', 409, 'LOCKED_AFTER_PAYROLL')
    }
    const set: Record<string, unknown> = {}
    for (const k of ['name', 'legalName', 'industry', 'companySize', 'primaryCountry', 'baseCurrency', 'timezone', 'logoUrl', 'employeeCodePrefix', 'employeeCodeDigits', 'address', 'poBox', 'phone', 'mobile', 'contactEmail', 'website', 'hiddenNav', 'attendanceStartsOn', 'payrollRounding']) if (body[k] !== undefined) set[k] = body[k]
    // How many Payroll admins approve a run is chosen while the company is being set up; afterwards a System admin changes it in Settings > Payroll
    if (body.payrollApprovals !== undefined) {
      if (before.onboardedAt) throw new AppError('Change this in Settings > Payroll', 409)
      set.payrollApprovals = body.payrollApprovals
    }
    const update: any = { $set: set }
    if (body.primaryCountry) update.$addToSet = { countryCodes: body.primaryCountry }
    if (body.fiscalYearStartMonth) set.fiscalYearStart = new Date(Date.UTC(new Date().getUTCFullYear(), body.fiscalYearStartMonth - 1, 1))
    const t: any = ser(await Tenant.findByIdAndUpdate(tenantId, update, { returnDocument: 'after' }).lean())
    // The root org unit carries the company name; keep it in step on rename
    if (body.name && body.name !== before.name) await OrgUnit.updateMany({ tenantId, parentId: { $in: [null, undefined] }, name: before.name }, { name: body.name })
    if (body.timezone) { await ResourceCalendar.updateMany({ tenantId, timezone: before.timezone }, { timezone: body.timezone }); forgetTenantTimezone(tenantId) }
    const { logoUrl: _a, ...oldVal } = shape(before)
    const { logoUrl: _b, ...newVal } = shape(t)
    await AuditLog.create({ tenantId, userId, action: 'COMPANY_UPDATED', entityType: 'tenant', entityId: tenantId, oldValue: oldVal, newValue: { ...newVal, logoChanged: body.logoUrl !== undefined } })
    return shape(t)
  },

  async setModules(tenantId: string, userId: string, modules: string[]) {
    const before = await load(tenantId)
    const allowed = entitlements(before.plan, before.addons).apps
    const clean = APP_KEYS.filter((k) => modules.includes(k) && allowed.includes(k))
    const refused = modules.filter((k) => (APP_KEYS as readonly string[]).includes(k) && !(allowed as string[]).includes(k))
    if (refused.length) throw new AppError(`Your plan does not include: ${refused.join(', ')}. Change the plan or add it as an add-on.`, 403, 'NOT_IN_PLAN')
    await assertNoLiveWork(tenantId, (before.modules ?? []).filter((m: string) => !(clean as string[]).includes(m)))
    const t: any = ser(await Tenant.findByIdAndUpdate(tenantId, { modules: clean }, { returnDocument: 'after' }).lean())
    forgetTenantModules(tenantId)
    if (clean.includes('leave') && !(before.modules ?? []).includes('leave')) void creditLeave(tenantId).catch((e: any) => console.error('[apps] leave credit failed:', e?.message))
    await AuditLog.create({ tenantId, userId, action: 'APPS_CHANGED', entityType: 'tenant', entityId: tenantId, oldValue: { modules: before.modules ?? [] }, newValue: { modules: clean } })
    return shape(t)
  },

  // Plan and add-ons. Billing is not built: this records the commercial choice and applies it. Apps no longer in the plan are switched off.
  async setPlan(tenantId: string, userId: string, plan: string, addons: string[]) {
    if (!PLANS.some((p) => p.key === plan)) throw new AppError('Unknown plan', 400, 'VALIDATION_ERROR')
    const before = await load(tenantId)
    const clean = [...new Set(addons.filter((a) => ADDONABLE.includes(a)))]
    const allowed = entitlements(plan, clean).apps as string[]
    const modules = (before.modules ?? []).filter((m: string) => allowed.includes(m))
    const t: any = ser(await Tenant.findByIdAndUpdate(tenantId, { plan, addons: clean, modules }, { returnDocument: 'after' }).lean())
    forgetTenantModules(tenantId)
    await AuditLog.create({ tenantId, userId, action: 'PLAN_CHANGED', entityType: 'tenant', entityId: tenantId, oldValue: { plan: before.plan ?? null, addons: before.addons ?? [] }, newValue: { plan, addons: clean, modules } })
    return shape(t)
  },

  // Company-wide sign-in rule: admins must use two-step sign-in
  async setSecurity(tenantId: string, userId: string, requireMfaForAdmins: boolean) {
    const t: any = ser(await Tenant.findByIdAndUpdate(tenantId, { mfaRequiredForAdmins: requireMfaForAdmins }, { returnDocument: 'after' }).lean())
    await AuditLog.create({ tenantId, userId, action: 'SECURITY_POLICY_CHANGED', entityType: 'tenant', entityId: tenantId, newValue: { mfaRequiredForAdmins: requireMfaForAdmins } })
    return shape(t)
  },

  async completeOnboarding(tenantId: string) {
    return shape(ser(await Tenant.findByIdAndUpdate(tenantId, { onboardedAt: new Date() }, { returnDocument: 'after' }).lean()))
  },
}
