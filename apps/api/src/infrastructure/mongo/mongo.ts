import crypto from 'crypto'
import mongoose, { Schema, SchemaDefinition } from 'mongoose'

// MongoDB (Atlas) data layer. Collections keep the names of the old SQL tables and ids stay UUID strings, so API
// responses are unchanged: toJSON turns _id into id and drops __v.
// ponytail: strict:false "loose" models for collections whose module is not ported yet; give each a real schema when its stage is done.

export async function connectMongo() {
  if (mongoose.connection.readyState === 1) return mongoose
  const uri = process.env.MONGO_URI
  if (!uri) throw new Error('MONGO_URI is not set')
  await mongoose.connect(uri, { dbName: process.env.MONGODB_DB || 'marichihr', serverSelectionTimeoutMS: 20000 })
  return mongoose
}

const uuid = () => crypto.randomUUID()

function build(def: SchemaDefinition, strict: boolean) {
  const s = new Schema<any>({ _id: { type: String, default: uuid }, ...def }, { timestamps: true, strict, versionKey: false })
  s.set('toJSON', { virtuals: false, transform: (_d, r: any) => { r.id = r._id; delete r._id; return r } })
  return s
}

function model<T = any>(name: string, collection: string, def: SchemaDefinition, indexes: Array<[Record<string, 1 | -1>, Record<string, unknown>?]> = [], strict = true) {
  const s = build(def, strict)
  for (const [spec, opts] of indexes) s.index(spec, opts)
  return (mongoose.models[name] as mongoose.Model<T>) || mongoose.model<any>(name, s, collection) as mongoose.Model<T>
}

const S = String, B = Boolean, D = Date, N = Number

export const Tenant = model('Tenant', 'tenants', { employeeCodeSeq: N,
  name: { type: S, required: true }, slug: { type: S, required: true }, countryCodes: { type: [S], default: [] },
  baseCurrency: { type: S, default: 'USD' }, fiscalYearStart: { type: D, required: true }, timezone: { type: S, default: 'UTC' },
  logoUrl: S, ssoProvider: S, legalName: S, industry: S, companySize: S, primaryCountry: S,
  notifySettings: Schema.Types.Mixed, notifyUsage: Schema.Types.Mixed, // the company's choices for email, WhatsApp and phone alerts; WhatsApp messages used this month
  employerNumbers: Schema.Types.Mixed, // the company's registration numbers with ZRA, NAPSA, NHIMA and WCFCB, printed in the statutory files
  payrollChangeLimitPct: N, payrollApprovals: S, payrollBlockFinalise: B, expenseMaxAgeDays: N, salarySignoffPct: N, mfaRequiredForAdmins: B, payslipTemplate: Schema.Types.Mixed, // flag pay that moves more than this % (default 10); 'one' lets a single Payroll admin approve (default two); the company's payslip layout choices
  payrollRounding: S, // 'whole' rounds every payslip amount to a whole currency unit; 'net' rounds only the net pay; empty keeps cents
  attendanceStartsOn: S, // YYYY-MM-DD: the nightly job marks nobody absent before this day
  address: S, poBox: S, phone: S, mobile: S, contactEmail: S, website: S, hiddenNav: { type: [S], default: [] }, // shown on payslips; hiddenNav = menu items this company does not want
  modules: { type: [S], default: [] }, plan: S, addons: { type: [S], default: [] }, employeeCodePrefix: { type: S, default: 'EMP' }, employeeCodeDigits: { type: N, default: 4 },
  ownerUserId: S, onboardedAt: D, active: { type: B, default: true }, payrollSignoffAbove: Schema.Types.Decimal128,
}, [[{ slug: 1 }, { unique: true }]])

export const Role = model('Role', 'roles', {
  tenantId: { type: S, required: true }, name: { type: S, required: true }, description: S, isSystemRole: { type: B, default: false },
}, [[{ tenantId: 1, name: 1 }, { unique: true }]])

// A user's roles are embedded (no join); roleName is kept next to roleId because the JWT carries role NAMES.
const UserRoleSub = new Schema<any>({
  _id: { type: S, default: uuid }, roleId: { type: S, required: true }, roleName: { type: S, required: true }, scopeType: S, scopeId: S,
  validFrom: { type: D, default: Date.now }, validUntil: D, delegatedBy: S, createdAt: { type: D, default: Date.now },
})

export const User = model('User', 'users', {
  tenantId: { type: S, required: true }, email: { type: S, required: true }, passwordHash: S, fullName: { type: S, required: true },
  phone: S, avatarUrl: S, active: { type: B, default: true }, archivedAt: D, archivedBy: S, archiveReason: S, lastLoginAt: D,
  mfaEnabled: { type: B, default: false }, mfaSecret: S, mfaLastStep: N, mfaRecovery: [S], googleSub: S, tourDoneAt: D,
  mustChangePassword: { type: B, default: false }, locale: S, hrScopeUnitIds: { type: [S], default: [] },
  notifyPrefs: { type: Schema.Types.Mixed, default: {} }, userRoles: { type: [UserRoleSub], default: [] },
}, [
  [{ tenantId: 1, email: 1 }, { unique: true }],
  // unique only when a Google account is linked (many users have none)
  [{ tenantId: 1, googleSub: 1 }, { unique: true, partialFilterExpression: { googleSub: { $type: 'string' } } }],
])

export const OrgUnit = model('OrgUnit', 'org_units', {
  tenantId: { type: S, required: true }, name: { type: S, required: true }, type: { type: S, required: true },
  parentId: S, managerId: S, active: { type: B, default: true },
}, [[{ tenantId: 1 }]], false)

// Core employee fields; the 360 sub-records (addresses, family, documents...) join in the employees step.
export const Employee = model('Employee', 'employees', {
  tenantId: { type: S, required: true }, userId: { type: S, required: true }, employeeCode: { type: S, required: true },
  orgUnitId: { type: S, required: true }, jobPositionId: S, managerId: S, resourceCalendarId: S, workLocationId: S,
  taxJurisdiction: S, legalEntityId: S, payGroupId: S,
  firstName: { type: S, required: true }, lastName: { type: S, required: true }, dateOfBirth: D, gender: S, nationality: S,
  personalEmail: S, workEmail: S, mobilePersonal: S, mobileWork: S,
  employmentType: { type: S, default: 'full_time' }, employmentStatus: { type: S, default: 'active' },
  hireDate: { type: D, required: true }, probationEndDate: D, confirmationDate: D, exitDate: D, exitReason: S,
  customFields: Schema.Types.Mixed, bankName: S, bankAccountNo: S, bankIfscSwift: S, bankVerified: { type: B, default: false },
  payMethod: S, momoNetwork: S, momoNumber: S, momoLast4: S, momoVerified: { type: B, default: false }, momoVerifiedBy: S, momoVerifiedAt: D, momoEnteredBy: S, momoCheckedAgainst: S, momoCheckNote: S, // how the person is paid (bank | mobile_money | cash); the mobile money number is stored encrypted
  bankVerifiedBy: S, bankVerifiedAt: D, bankCheckedAgainst: S, bankCheckNote: S, bankProofs: [Schema.Types.Mixed], active: { type: B, default: true }, archivedAt: D, archivedBy: S, archiveReason: S,
}, [
  [{ tenantId: 1, employeeCode: 1 }, { unique: true }],
  [{ userId: 1 }, { unique: true }],
  [{ tenantId: 1, managerId: 1 }],
], false)

export const RefreshToken = model('RefreshToken', 'refresh_tokens', {
  userId: { type: S, required: true }, token: { type: S, required: true }, expiresAt: { type: D, required: true }, revokedAt: D,
}, [[{ token: 1 }, { unique: true }], [{ expiresAt: 1 }, { expireAfterSeconds: 0 }]])

// Collections that signup fills but whose modules are ported later
const loose = (name: string, collection: string) => model(name, collection, {}, [], false)
export const LeaveType = loose('LeaveType', 'leave_types')
export const ActivityType = loose('ActivityType', 'activity_types')
export const ExpenseCategory = loose('ExpenseCategory', 'expense_categories')
export const PayrollInputType = loose('PayrollInputType', 'payroll_input_types')
export const ShiftTemplate = loose('ShiftTemplate', 'shift_templates')
export const ResourceCalendar = loose('ResourceCalendar', 'resource_calendars')
export const LeaveBalance = loose('LeaveBalance', 'leave_balances')
export const JobPosition = loose('JobPosition', 'job_positions')
export const AuditLog = loose('AuditLog', 'audit_logs')
export const WorkLocation = loose('WorkLocation', 'work_locations')
export const LegalEntity = model('LegalEntity', 'legal_entities', {}, [[{ tenantId: 1, name: 1 }, { unique: true }]], false)
export const PayGroup = model('PayGroup', 'pay_groups', {}, [[{ tenantId: 1, name: 1 }, { unique: true }]], false)
export const DomainEvent = loose('DomainEvent', 'domain_events')
export const PositionHistory = loose('PositionHistory', 'employee_position_history')


// ─── Salary and contracts (stage 2) ───
export const SalaryRuleCategory = model('SalaryRuleCategory', 'salary_rule_categories', { name: { type: S, required: true }, code: { type: S, required: true }, sequence: { type: N, required: true } }, [[{ code: 1 }, { unique: true }]])
export const StatutoryTable = model('StatutoryTable', 'statutory_tables', {
  country: S, code: { type: S, required: true }, name: S, effectiveFrom: { type: D, required: true }, params: Schema.Types.Mixed, sourceUrl: S, sourceNote: S,
  verified: { type: B, default: false }, tenantId: { type: S, default: null }, createdBy: S,
}, [[{ code: 1, effectiveFrom: 1, tenantId: 1 }, { unique: true }]], false)
export const SalaryStructureType = model('SalaryStructureType', 'salary_structure_types', {
  tenantId: { type: S, required: true }, name: { type: S, required: true }, wageType: { type: S, default: 'monthly' }, active: { type: B, default: true },
}, [[{ tenantId: 1, name: 1 }, { unique: true }]])
// A structure's rules are embedded (they are always read with it); categoryCode sits next to categoryId so the payroll engine needs no join
const SalaryRuleSub = new Schema<any>({
  _id: { type: S, default: uuid }, categoryId: { type: S, required: true }, categoryCode: { type: S, required: true }, name: { type: S, required: true }, code: { type: S, required: true },
  sequence: { type: N, required: true }, amountType: { type: S, required: true }, amountFixed: Number, amountPercentage: Number, amountPercentageBase: S, pythonCode: S,
  conditionSelect: { type: S, default: 'always' }, conditionExpr: S, appearsOnPayslip: { type: B, default: true }, active: { type: B, default: true }, createdAt: { type: D, default: Date.now },
})
export const SalaryStructure = model('SalaryStructure', 'salary_structures', {
  tenantId: { type: S, required: true }, structureTypeId: { type: S, required: true }, name: { type: S, required: true }, code: { type: S, required: true },
  countryCode: S, description: S, active: { type: B, default: true }, rules: { type: [SalaryRuleSub], default: [] },
}, [[{ tenantId: 1, code: 1 }, { unique: true }], [{ 'rules._id': 1 }]])
// ponytail: money is stored as Number (the API already rounds to cents); move to Decimal128 if amounts ever exceed ~2^53 cents
export const GradeBand = model('GradeBand', 'grade_bands', {
  tenantId: { type: S, required: true }, code: { type: S, required: true }, name: { type: S, required: true }, salaryMin: { type: N, required: true }, salaryMid: { type: N, required: true },
  salaryMax: { type: N, required: true }, currency: { type: S, required: true }, active: { type: B, default: true },
}, [[{ tenantId: 1, code: 1 }, { unique: true }]])
const TransitionSub = new Schema<any>({ _id: { type: S, default: uuid }, fromState: S, toState: S, transitionedBy: S, reason: S, createdAt: { type: D, default: Date.now } })
export const EmployeeContract = model('EmployeeContract', 'employee_contracts', {
  tenantId: { type: S, required: true }, employeeId: { type: S, required: true }, ctcAnnual: { type: N, required: true }, wageMonthly: { type: N, required: true }, currency: { type: S, required: true },
  variablePayPercent: { type: N, default: 0 }, components: Schema.Types.Mixed, noticePeriodDays: { type: N, default: 30 }, effectiveFrom: { type: D, required: true }, effectiveUntil: D, salaryStructureId: S, gradeBandId: S,
  revisionReason: S, createdBy: S, status: { type: S, default: 'new' }, stateChangedAt: D, stateChangedBy: S, expiryAlertSent: { type: B, default: false }, active: { type: B, default: true },
  stateTransitions: { type: [TransitionSub], default: [] },
}, [[{ tenantId: 1, status: 1 }], [{ employeeId: 1, status: 1 }], [{ salaryStructureId: 1 }]])


// ─── Payroll (stage 3) ───
export const PayrollCycle = model('PayrollCycle', 'payroll_cycles', {
  tenantId: { type: S, required: true }, payPeriodStart: { type: D, required: true }, payPeriodEnd: { type: D, required: true }, cycleType: { type: S, default: 'monthly' },
  offCycle: { type: B, default: false }, reason: S, correctsCycleId: S, legalEntityId: S, payGroupId: S, status: { type: S, default: 'draft' }, attendanceLockedAt: D,
  approvedBy: S, approvedAt: D, financeApprovedBy: S, financeApprovedAt: D, signoffBy: S, signoffAt: D, disbursedAt: D, payslipsReleasedAt: D,
  progress: Schema.Types.Mixed, runReport: Schema.Types.Mixed, singleApproval: B, paidAt: D, paidBy: S, paidNote: S, paidAmount: N, // run progress, who was left out and the warnings (kept after the run), one-approval mode, and when it was paid at the bank
}, [[{ tenantId: 1, payPeriodStart: -1 }]])
// A payslip's lines and worked-day rows are embedded: they are always read and replaced with it
const PayslipLineSub = new Schema<any>({
  _id: { type: S, default: uuid }, salaryRuleId: S, category: { type: S, required: true }, name: S, code: S, sequence: N, amount: { type: N, required: true }, quantity: { type: N, default: 1 }, rate: { type: N, default: 1 },
  computationMethod: S, formulaUsed: S, sourceRefType: S, sourceRefId: S, statutoryRef: Schema.Types.Mixed,
})
const WorkedDaySub = new Schema<any>({ _id: { type: S, default: uuid }, dayType: S, numberOfDays: N, numberOfHours: N })
export const Payslip = model('Payslip', 'payslips', {
  tenantId: { type: S, required: true }, payrollCycleId: { type: S, required: true }, employeeId: { type: S, required: true }, salaryStructureId: S, contractId: S,
  grossEarnings: { type: N, required: true }, totalDeductions: { type: N, required: true }, netPay: { type: N, required: true }, currency: { type: S, required: true },
  workingDays: N, paidDays: N, lwpDays: N, status: { type: S, default: 'draft' }, withheld: { type: B, default: false }, withheldReason: S, disbursedAt: D,
  lines: { type: [PayslipLineSub], default: [] }, workedDays: { type: [WorkedDaySub], default: [] },
}, [[{ payrollCycleId: 1, employeeId: 1 }, { unique: true }], [{ employeeId: 1 }], [{ tenantId: 1 }]])
export const PayrollInput = model('PayrollInput', 'payroll_inputs', {
  tenantId: { type: S, required: true }, payrollCycleId: { type: S, required: true }, employeeId: { type: S, required: true }, inputTypeId: { type: S, required: true }, amount: { type: N, required: true },
  description: S, addedBy: { type: S, required: true }, approvedBy: S, approvedAt: D,
}, [[{ payrollCycleId: 1 }]])
export const Notification = loose('Notification', 'notifications')

// ── Helpdesk and Timesheets (MongoDB only; routes in modules/helpdesk and modules/timesheets)
export const Counter = model('Counter', 'counters', {}, [], false) // { _id: 'helpdesk:<tenantId>', n }
export const HelpdeskCategory = model('HelpdeskCategory', 'helpdesk_categories', {}, [[{ tenantId: 1, name: 1 }, { unique: true }]], false)
export const HelpdeskTicket = model('HelpdeskTicket', 'helpdesk_tickets', {}, [[{ tenantId: 1, number: 1 }, { unique: true }], [{ tenantId: 1, requesterUserId: 1, createdAt: -1 }], [{ tenantId: 1, status: 1, createdAt: -1 }]], false)
export const TsProject = model('TsProject', 'ts_projects', {}, [[{ tenantId: 1, code: 1 }, { unique: true }]], false)
export const TsWeek = model('TsWeek', 'ts_weeks', {}, [[{ tenantId: 1, employeeId: 1, weekStart: 1 }, { unique: true }], [{ tenantId: 1, status: 1 }]], false)

export const ConfirmationCase = model('ConfirmationCase', 'confirmation_cases', {}, [[{ tenantId: 1, employeeId: 1, status: 1 }]], false)
// Alumni portal: who keeps a restricted login after leaving, and their letter requests
export const AlumniAccess = model('AlumniAccess', 'alumni_access', {}, [[{ tenantId: 1, employeeId: 1 }, { unique: true }], [{ userId: 1 }]], false)
export const AlumniLetter = model('AlumniLetter', 'alumni_letters', {}, [[{ tenantId: 1, status: 1, createdAt: -1 }], [{ tenantId: 1, employeeId: 1 }]], false)
// Advanced performance management: competencies, review cycles, appraisals, 360 feedback, improvement plans
export const AppraisalCompetency = model('AppraisalCompetency', 'appraisal_competencies', {}, [[{ tenantId: 1, name: 1 }, { unique: true }]], false)
export const AppraisalCycle = model('AppraisalCycle', 'appraisal_cycles', {}, [[{ tenantId: 1, name: 1 }, { unique: true }]], false)
export const Appraisal = model('Appraisal', 'appraisals', {}, [[{ cycleId: 1, employeeId: 1 }, { unique: true }], [{ tenantId: 1, employeeId: 1 }], [{ tenantId: 1, managerEmployeeId: 1 }]], false)
export const PeerFeedback = model('PeerFeedback', 'appraisal_peer_feedback', {}, [[{ appraisalId: 1, reviewerEmployeeId: 1 }, { unique: true }], [{ tenantId: 1, reviewerEmployeeId: 1 }]], false)
export const ImprovementPlan = model('ImprovementPlan', 'improvement_plans', {}, [[{ tenantId: 1, employeeId: 1, status: 1 }]], false)
// Hot lookups found by the 5,000-person load test: without these the database reads every row (directory sort, bell, audit log, event pump)
// sign-in looks people up by email, case-insensitively (collation), which only an index with the same collation can serve
User.schema.index({ email: 1 }, { collation: { locale: 'en', strength: 2 } })
User.schema.index({ tenantId: 1, email: 1 }, { name: 'tenant_email_ci', collation: { locale: 'en', strength: 2 } })
Employee.schema.index({ tenantId: 1, lastName: 1, firstName: 1 })
Employee.schema.index({ tenantId: 1, active: 1, orgUnitId: 1 })
Employee.schema.index({ tenantId: 1, mobilePersonal: 1 }) // the phone-number-in-use check on every new person
Employee.schema.index({ tenantId: 1, mobileWork: 1 })
AuditLog.schema.index({ tenantId: 1, createdAt: -1 })
AuditLog.schema.index({ tenantId: 1, entityType: 1, entityId: 1 })
DomainEvent.schema.index({ status: 1, createdAt: 1 })
Notification.schema.index({ tenantId: 1, userId: 1, readAt: 1 })
Notification.schema.index({ userId: 1, createdAt: -1 })
export const ALL_MODELS = [Tenant, Role, User, OrgUnit, Employee, RefreshToken, LeaveType, ActivityType, ExpenseCategory, PayrollInputType, ShiftTemplate, ResourceCalendar, LeaveBalance, JobPosition, AuditLog, WorkLocation, LegalEntity, PayGroup, DomainEvent, PositionHistory, SalaryRuleCategory, StatutoryTable, SalaryStructureType, SalaryStructure, GradeBand, EmployeeContract, PayrollCycle, Payslip, PayrollInput, Notification, Counter, HelpdeskCategory, HelpdeskTicket, TsProject, TsWeek, ConfirmationCase, AlumniAccess, AlumniLetter, AppraisalCompetency, AppraisalCycle, Appraisal, PeerFeedback, ImprovementPlan]

// Create collections and indexes up front (needed before the first transaction writes to them)
export async function syncMongoIndexes() {
  for (const m of ALL_MODELS) { await m.createCollection().catch(() => undefined); await m.syncIndexes() }
}
