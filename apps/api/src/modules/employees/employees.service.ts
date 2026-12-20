import { employeeRepository, orgUnitRepository, jobPositionRepository, workLocationRepository } from './employees.repository'
import { CreateEmployeeDto, UpdateEmployeeDto, CreateOrgUnitDto, CreateJobPositionDto, CreateWorkLocationDto, AddSkillDto, AddResumeLineDto } from './employees.types'
import { AppError } from '../../shared/utils/AppError'
import { eventBus, prepareEvent } from '../../infrastructure/events/eventBus'
import { insertRows } from '../../infrastructure/database/insertRows'
import { buildMeta } from '../../shared/utils/pagination'
import { prisma } from '../../infrastructure/database/prisma'
import bcrypt from 'bcryptjs'
import { assertMasters } from '../masters/masters.service'
import { historyRow, assertCreateMandatory } from './record.service'
import crypto from 'crypto'
import { UpdateEmployeeSchema } from './employees.schema'
import { encryptField, decryptField, last4 } from '../../shared/utils/crypto'
import { AccessUser, assertProfileAccess, getReportingSubtreeIds, hrScope, clearHrScope } from '../../shared/utils/access'

// Every id supplied by a client must point at a record in the caller's own tenant
export async function assertRefsInTenant(tenantId: string, refs: {
  parentOrgUnitId?: string
  orgUnitId?: string
  jobPositionId?: string
  managerId?: string
  workLocationId?: string
  resourceCalendarId?: string
  legalEntityId?: string | null
  payGroupId?: string | null
}) {
  const checks: [string | undefined, string, () => Promise<unknown>][] = [
    [refs.parentOrgUnitId, 'Parent org unit', () => prisma.orgUnit.findFirst({ where: { id: refs.parentOrgUnitId, tenantId }, select: { id: true } })],
    [refs.orgUnitId, 'Org unit', () => prisma.orgUnit.findFirst({ where: { id: refs.orgUnitId, tenantId }, select: { id: true } })],
    [refs.jobPositionId, 'Job position', () => prisma.jobPosition.findFirst({ where: { id: refs.jobPositionId, tenantId }, select: { id: true } })],
    [refs.managerId, 'Manager', () => prisma.employee.findFirst({ where: { id: refs.managerId, tenantId }, select: { id: true } })],
    [refs.workLocationId, 'Work location', () => prisma.workLocation.findFirst({ where: { id: refs.workLocationId, tenantId }, select: { id: true } })],
    [refs.resourceCalendarId, 'Resource calendar', () => prisma.resourceCalendar.findFirst({ where: { id: refs.resourceCalendarId, tenantId }, select: { id: true } })],
    [refs.legalEntityId ?? undefined, 'Legal entity', () => prisma.legalEntity.findFirst({ where: { id: refs.legalEntityId!, tenantId, active: true }, select: { id: true } })],
    [refs.payGroupId ?? undefined, 'Pay group', () => prisma.payGroup.findFirst({ where: { id: refs.payGroupId!, tenantId, active: true }, select: { id: true } })],
  ]
  const present = checks.filter(([value]) => value)
  const found = await Promise.all(present.map(([, , lookup]) => lookup()))
  const missing = present.find((_, i) => !found[i])
  if (missing) throw new AppError(`${missing[1]} not found`, 404)
}

export const orgUnitService = {
  async getTree(tenantId: string) {
    const units = await orgUnitRepository.getTree(tenantId)
    return units.filter((u) => !u.parentId)
  },

  async getById(id: string, tenantId: string) {
    const unit = await orgUnitRepository.findById(id, tenantId)
    if (!unit) throw new AppError('Org unit not found', 404)
    return unit
  },

  async create(tenantId: string, data: CreateOrgUnitDto) {
    await assertRefsInTenant(tenantId, { parentOrgUnitId: data.parentId })
    return orgUnitRepository.create(tenantId, data)
  },

  async update(id: string, tenantId: string, data: Partial<CreateOrgUnitDto>, updatedBy: string) {
    const unit = await orgUnitRepository.findById(id, tenantId)
    if (!unit) throw new AppError('Org unit not found', 404)
    if (data.parentId === id) throw new AppError('An org unit cannot be its own parent', 400)
    await assertRefsInTenant(tenantId, { parentOrgUnitId: data.parentId })
    // Moving a unit under one of its own sub-units would cut that branch off the tree
    if (data.parentId) {
      const units = await prisma.orgUnit.findMany({ where: { tenantId }, select: { id: true, parentId: true } })
      const parentOf = new Map(units.map((u) => [u.id, u.parentId]))
      for (let p: string | null | undefined = data.parentId, hops = 0; p && hops < 50; p = parentOf.get(p), hops++) {
        if (p === id) throw new AppError('A unit cannot move under one of its own sub-units', 400)
      }
    }
    return orgUnitRepository.update(id, tenantId, data)
  },

  async archive(id: string, tenantId: string, archivedBy: string, reason: string) {
    const unit = await orgUnitRepository.findById(id, tenantId)
    if (!unit) throw new AppError('Org unit not found', 404)

    const employeeCount = unit._count.employees
    if (employeeCount > 0) {
      throw new AppError(`Cannot archive org unit with ${employeeCount} active employees`, 400)
    }
    const children = await prisma.orgUnit.count({ where: { tenantId, parentId: id, active: true } })
    if (children) throw new AppError(`Move or archive its ${children} sub-unit${children > 1 ? 's' : ''} first`, 400)

    return orgUnitRepository.archive(id, tenantId, archivedBy, reason)
  },
}

export const jobPositionService = {
  async list(tenantId: string, orgUnitId?: string) {
    return jobPositionRepository.list(tenantId, orgUnitId)
  },

  async create(tenantId: string, data: CreateJobPositionDto) {
    await assertRefsInTenant(tenantId, { orgUnitId: data.orgUnitId })
    return jobPositionRepository.create(tenantId, data)
  },

  async update(id: string, tenantId: string, data: Partial<CreateJobPositionDto>) {
    const position = await prisma.jobPosition.findFirst({ where: { id, tenantId }, select: { id: true } })
    if (!position) throw new AppError('Job position not found', 404)
    await assertRefsInTenant(tenantId, { orgUnitId: data.orgUnitId })
    return jobPositionRepository.update(id, data)
  },
}

// Positions and locations are archived (never deleted) once nobody active holds them
async function archiveMaster(kind: 'jobPosition' | 'workLocation', id: string, tenantId: string, userId: string) {
  const row = await (prisma[kind] as any).findFirst({ where: { id, tenantId } })
  if (!row) throw new AppError(kind === 'jobPosition' ? 'Job position not found' : 'Work location not found', 404)
  const inUse = await prisma.employee.count({ where: { tenantId, active: true, [kind === 'jobPosition' ? 'jobPositionId' : 'workLocationId']: id } })
  if (inUse) throw new AppError(`${inUse} active ${inUse === 1 ? 'person uses' : 'people use'} it; move them first`, 400)
  await (prisma[kind] as any).update({ where: { id }, data: { active: false } })
  await prisma.auditLog.create({ data: { tenantId, userId, action: kind === 'jobPosition' ? 'JOB_POSITION_ARCHIVED' : 'WORK_LOCATION_ARCHIVED', entityType: kind === 'jobPosition' ? 'job_position' : 'work_location', entityId: id, newValue: { name: row.title ?? row.name } } })
  return { archived: true }
}
export const archiveJobPosition = (id: string, tenantId: string, userId: string) => archiveMaster('jobPosition', id, tenantId, userId)
export const archiveWorkLocation = (id: string, tenantId: string, userId: string) => archiveMaster('workLocation', id, tenantId, userId)

// Every master list with how many entries it has, for the Masters hub
export async function mastersOverview(tenantId: string) {
  const active = { tenantId, active: true }
  const [units, people, positions, locations, grades, leaveTypes, calendars, expenseCats, incentiveTypes, inputTypes, structures, activityTypes] = await Promise.all([
    prisma.orgUnit.findMany({ where: active, select: { id: true, name: true, type: true, parentId: true, costCenter: true } }),
    prisma.employee.groupBy({ by: ['orgUnitId'], where: active, _count: true }),
    prisma.jobPosition.count({ where: active }),
    prisma.workLocation.count({ where: active }),
    prisma.gradeBand.count({ where: { tenantId } }),
    prisma.leaveType.count({ where: active }),
    prisma.holidayCalendar.count({ where: active }),
    prisma.expenseCategory.count({ where: { tenantId } }),
    prisma.incentiveType.count({ where: active }),
    prisma.payrollInputType.count({ where: active }),
    prisma.salaryStructure.count({ where: { tenantId } }),
    prisma.activityType.count({ where: { tenantId } }),
  ])
  const headcount = new Map(people.map((p) => [p.orgUnitId, p._count]))
  return {
    units: units.map((u) => ({ ...u, headcount: headcount.get(u.id) ?? 0 })),
    counts: { departments: units.length, positions, locations, grades, leaveTypes, calendars, expenseCats, incentiveTypes, inputTypes, structures, activityTypes },
  }
}

export const workLocationService = {
  async list(tenantId: string) {
    return workLocationRepository.list(tenantId)
  },

  async create(tenantId: string, data: CreateWorkLocationDto) {
    return workLocationRepository.create(tenantId, data)
  },

  async update(id: string, tenantId: string, data: Partial<CreateWorkLocationDto>) {
    const location = await prisma.workLocation.findFirst({ where: { id, tenantId }, select: { id: true } })
    if (!location) throw new AppError('Work location not found', 404)
    return workLocationRepository.update(id, data)
  },
}

// Never return the stored (encrypted) account number — expose only the last 4 digits
function toSafeEmployee<T extends Record<string, any>>(employee: T) {
  const { bankAccountNo, ...rest } = employee
  let bankAccountLast4: string | null = null
  if (bankAccountNo) {
    try {
      bankAccountLast4 = last4(decryptField(bankAccountNo))
    } catch {
      console.warn(`[bank] could not decrypt account number for employee ${rest.id}`)
    }
  }
  return { ...rest, bankAccountLast4 }
}

const UPDATABLE_FIELDS = new Set(Object.keys(UpdateEmployeeSchema.shape.body.shape))

const hasAnyRole = (user: AccessUser, ...roles: string[]) => roles.some((r) => user.roleIds.includes(r))

// What this viewer may see on another person's record: compensation (contracts) and bank fields are
// limited to the person themself and payroll staff (bank also to HR, who keeps the details on file; managers get neither)
function shapeEmployeeForViewer(employee: Record<string, any>, user: AccessUser) {
  const self = !!user.employeeId && user.employeeId === employee.id
  const canCompensation = self || hasAnyRole(user, 'payroll_admin', 'compliance_officer')
  const canBank = self || hasAnyRole(user, 'hr_admin', 'payroll_admin')

  const safe: Record<string, any> = toSafeEmployee(employee)
  if (!canCompensation) delete safe.contracts
  if (!canBank) {
    for (const key of ['bankAccountLast4', 'bankName', 'bankIfscSwift', 'bankVerified', 'bankVerifiedBy', 'bankVerifiedAt']) delete safe[key]
  }
  return safe
}

export const employeeService = {
  async list(tenantId: string, query: any, user: AccessUser) {
    // HR/payroll/compliance see everyone; managers see themselves and their reporting subtree; others nothing
    let ids: string[] | undefined
    if (!hasAnyRole(user, 'hr_admin', 'payroll_admin', 'compliance_officer')) {
      if (!user.roleIds.includes('manager') || !user.employeeId) throw new AppError('You do not have access to the employee directory', 403)
      ids = [user.employeeId, ...(await getReportingSubtreeIds(user.employeeId, tenantId))]
    }
    // HR Business Partner: only their departments (themself included)
    const units = !hasAnyRole(user, 'payroll_admin', 'compliance_officer') ? await hrScope(user) : null
    if (units) ids = [...new Set([...(await prisma.employee.findMany({ where: { tenantId, orgUnitId: { in: [...units] } }, select: { id: true } })).map((e) => e.id), ...(user.employeeId ? [user.employeeId] : [])])]

    const result = await employeeRepository.list(tenantId, {
      page: parseInt(query.page) || 1,
      limit: parseInt(query.limit) || 25,
      search: query.search,
      orgUnitId: query.orgUnitId,
      employmentType: query.employmentType,
      employmentStatus: query.employmentStatus,
      showArchived: query.showArchived === 'true',
      ids,
    })

    return {
      data: result.employees.map((e: any) => shapeEmployeeForViewer(e, user)),
      meta: buildMeta(result.total, result.page, result.limit),
    }
  },

  async getById(id: string, tenantId: string, user: AccessUser) {
    await assertProfileAccess(user, id)
    const employee = await employeeRepository.findById(id, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)
    return shapeEmployeeForViewer(employee, user)
  },

  async create(tenantId: string, data: CreateEmployeeDto, createdBy: string) {
    // Independent lookups go out together (each database round trip is expensive)
    const [existingUser, , employeeCode, employeeRole, leaveTypes, defaultCalendar] = await Promise.all([
      prisma.user.findFirst({ where: { tenantId, email: { equals: data.workEmail, mode: 'insensitive' } }, select: { id: true } }),
      assertRefsInTenant(tenantId, {
        orgUnitId: data.orgUnitId,
        jobPositionId: data.jobPositionId,
        managerId: data.managerId,
        workLocationId: data.workLocationId,
        legalEntityId: (data as any).legalEntityId,
        payGroupId: (data as any).payGroupId,
        resourceCalendarId: data.resourceCalendarId,
      }),
      employeeRepository.generateEmployeeCode(tenantId),
      prisma.role.findFirst({ where: { tenantId, name: 'employee' } }),
      prisma.leaveType.findMany({ where: { tenantId, active: true }, select: { id: true } }),
      data.resourceCalendarId ? null : prisma.resourceCalendar.findFirst({ where: { tenantId, active: true }, orderBy: { createdAt: 'asc' }, select: { id: true } }),
      assertMasters(tenantId, { employment_type: data.employmentType ?? 'full_time', gender: data.gender, nationality: data.nationality, relationship: data.emergencyContactRelation }),
      assertCreateMandatory(tenantId, data as any),
    ])
    if (existingUser) {
      throw new AppError('An employee with this email already exists', 409)
    }
    // New people follow the company's working week unless told otherwise (attendance and payroll rely on it)
    if (!data.resourceCalendarId && defaultCalendar) data = { ...data, resourceCalendarId: defaultCalendar.id }

    // User, role, employee, leave balances, the domain event and its chatter line go in as ONE statement
    const now = new Date().toISOString()
    const userId = crypto.randomUUID()
    const employeeId = crypto.randomUUID()
    const dateOnly = (v?: string) => (v ? new Date(v.slice(0, 10) + 'T00:00:00.000Z').toISOString() : null)
    const employeeRow: Record<string, unknown> = {
      id: employeeId, tenantId, userId, orgUnitId: data.orgUnitId, jobPositionId: data.jobPositionId ?? null, managerId: data.managerId ?? null,
      resourceCalendarId: data.resourceCalendarId ?? null, workLocationId: data.workLocationId ?? null, legalEntityId: (data as any).legalEntityId ?? null, payGroupId: (data as any).payGroupId ?? null, taxJurisdiction: data.taxJurisdiction ?? null,
      firstName: data.firstName, lastName: data.lastName, workEmail: data.workEmail, personalEmail: data.personalEmail ?? null,
      dateOfBirth: dateOnly(data.dateOfBirth), gender: data.gender ?? null, nationality: data.nationality ?? null,
      mobilePersonal: data.mobilePersonal ?? null, mobileWork: data.mobileWork ?? null, emergencyContactName: data.emergencyContactName ?? null,
      emergencyContactPhone: data.emergencyContactPhone ?? null, emergencyContactRelation: data.emergencyContactRelation ?? null,
      employmentType: data.employmentType ?? 'full_time', employmentStatus: 'active', hireDate: dateOnly(data.hireDate), bankVerified: false, active: true,
      createdAt: now, updatedAt: now,
    }
    // Codes come from the highest existing one, so two people added at the same moment can collide: take the next and retry
    let code = data.employeeCode ?? employeeCode
    for (let attempt = 0; ; attempt++) {
      const event = prepareEvent(tenantId, 'employee.created', { employeeId, employeeCode: code, name: `${data.firstName} ${data.lastName}`, email: data.workEmail, createdBy })
      try {
        await insertRows({
          users: [{ id: userId, tenantId, email: data.workEmail, fullName: `${data.firstName} ${data.lastName}`, passwordHash: null, active: true, mfaEnabled: false, mustChangePassword: false, notifyPrefs: {}, hrScopeUnitIds: [], createdAt: now, updatedAt: now }],
          user_roles: employeeRole ? [{ id: crypto.randomUUID(), userId, roleId: employeeRole.id, scopeType: 'org', validFrom: now, createdAt: now }] : [],
          employees: [{ ...employeeRow, employeeCode: code }],
          employee_position_history: [historyRow(employeeId, createdBy, data as any, employeeRow.hireDate as string, 'Joined')],
          leave_balances: leaveTypes.map((lt) => ({ employeeId, leaveTypeId: lt.id, balanceDays: 0, usedDays: 0, pendingDays: 0, encashedDays: 0, lapsedDays: 0, asOfDate: now })),
          ...event.rows,
        })
        event.after()
        break
      } catch (err: any) {
        const dupCode = /employeeCode|employees_tenantId_employeeCode/.test(String(err?.message))
        if (/users_tenantId_email_key/.test(String(err?.message))) throw new AppError('An employee with this email already exists', 409)
        if (!dupCode || attempt >= 4) throw err
        if (data.employeeCode) throw new AppError(`Employee ID ${code} is already used`, 409)
        code = code.replace(/\d+$/, (d) => String(Number(d) + 1 + attempt).padStart(d.length, '0'))
      }
    }
    const employee = { ...employeeRow, employeeCode: code, hireDate: new Date(employeeRow.hireDate as string), createdAt: new Date(now), updatedAt: new Date(now), bankAccountNo: null } as any

    await prisma.auditLog.create({ data: { tenantId, userId: createdBy, action: 'EMPLOYEE_CREATED', entityType: 'employee', entityId: employee.id, newValue: { employeeCode: code, name: `${data.firstName} ${data.lastName}`, workEmail: data.workEmail, hireDate: data.hireDate } } })
    return {
      employee: toSafeEmployee(employee),
      message: 'Employee created. Grant login access to let them sign in.',
    }
  },

  async update(id: string, tenantId: string, data: UpdateEmployeeDto, updatedBy: string) {
    const employee = await employeeRepository.findById(id, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)

    // Only schema-declared fields may be written here; bank details go through updateBank/verifyBank
    const safeData = Object.fromEntries(
      Object.entries(data).filter(([key]) => UPDATABLE_FIELDS.has(key))
    ) as UpdateEmployeeDto

    if (safeData.managerId === id) throw new AppError('An employee cannot be their own manager', 400)
    // Only values that change are checked, so records holding a since-retired value can still be edited
    await assertMasters(tenantId, {
      employment_type: safeData.employmentType !== employee.employmentType ? safeData.employmentType : undefined,
      gender: safeData.gender !== employee.gender ? safeData.gender : undefined,
      nationality: safeData.nationality !== employee.nationality ? safeData.nationality : undefined,
      relationship: safeData.emergencyContactRelation !== employee.emergencyContactRelation ? safeData.emergencyContactRelation : undefined,
    })
    await assertRefsInTenant(tenantId, {
      orgUnitId: safeData.orgUnitId,
      jobPositionId: safeData.jobPositionId,
      managerId: safeData.managerId,
      workLocationId: safeData.workLocationId,
      resourceCalendarId: safeData.resourceCalendarId,
      legalEntityId: (safeData as any).legalEntityId,
      payGroupId: (safeData as any).payGroupId,
    })

    const updated = await employeeRepository.update(id, safeData)
    // Before/after for exactly the fields that changed (dates as YYYY-MM-DD)
    const show = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null)
    const changed = Object.keys(safeData).filter((k) => String(show((employee as any)[k])) !== String(show((safeData as any)[k])))
    if (changed.length) {
      await prisma.auditLog.create({ data: {
        tenantId, userId: updatedBy, action: 'EMPLOYEE_UPDATED', entityType: 'employee', entityId: id,
        oldValue: Object.fromEntries(changed.map((k) => [k, show((employee as any)[k])])) as any,
        newValue: Object.fromEntries(changed.map((k) => [k, show((safeData as any)[k])])) as any,
      } })
    }

    // Placement edited directly still lands in position history, effective today
    const placement = ['orgUnitId', 'jobPositionId', 'managerId', 'workLocationId', 'employmentType']
    if (changed.some((k) => placement.includes(k))) {
      const h = historyRow(id, updatedBy, { ...Object.fromEntries(changed.filter((k) => placement.includes(k)).map((k) => [k, (safeData as any)[k] ?? ''])) }, new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z', 'Profile edit')
      await prisma.employeePositionHistory.create({ data: { ...h, effectiveFrom: new Date(h.effectiveFrom), appliedAt: new Date(), createdAt: new Date() } })
    }

    await eventBus.publish(tenantId, 'employee.updated', {
      employeeId: id,
      updatedBy,
      changes: Object.keys(safeData),
    })

    return toSafeEmployee(updated)
  },

  async updateBank(id: string, tenantId: string, userId: string, dto: { bankName: string; bankAccountNo: string; bankIfscSwift?: string }) {
    await assertMasters(tenantId, { bank: dto.bankName })
    const employee = await employeeRepository.findById(id, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)

    const updated = await prisma.employee.update({
      where: { id },
      data: {
        bankName: dto.bankName,
        bankAccountNo: encryptField(dto.bankAccountNo),
        bankIfscSwift: dto.bankIfscSwift ?? null,
        bankVerified: false,
        bankVerifiedBy: null,
        bankVerifiedAt: null,
      },
    })

    await prisma.auditLog.create({
      data: {
        tenantId, userId, action: 'BANK_DETAILS_UPDATED', entityType: 'employee', entityId: id,
        newValue: { bankName: dto.bankName, last4: last4(dto.bankAccountNo) },
      },
    })

    return toSafeEmployee(updated)
  },

  async verifyAllBanks(tenantId: string, userId: string, _dto: { checkedAgainst?: string; note?: string } = {}) {
    const pending = await prisma.employee.findMany({ where: { tenantId, active: true, bankVerified: false, bankName: { not: null }, bankAccountNo: { not: null } }, select: { id: true } })
    let verified = 0, skippedOwn = 0
    for (const p of pending) {
      try { await employeeService.verifyBank(p.id, tenantId, userId); verified++ } catch (e: any) { if (e?.statusCode === 403 || e?.status === 403) skippedOwn++; else throw e }
    }
    return { verified, skippedOwn }
  },

  async verifyBank(id: string, tenantId: string, userId: string, _dto: { checkedAgainst?: string; note?: string } = {}) {
    const employee = await prisma.employee.findFirst({ where: { id, tenantId } })
    if (!employee) throw new AppError('Employee not found', 404)
    if (!employee.bankAccountNo || !employee.bankName) throw new AppError('This employee has no bank details to verify', 400)

    const lastWrite = await prisma.auditLog.findFirst({
      where: { tenantId, entityType: 'employee', entityId: id, action: 'BANK_DETAILS_UPDATED' },
      orderBy: { createdAt: 'desc' },
    })
    if (lastWrite?.userId === userId) {
      throw new AppError('Bank details must be verified by a different user than the one who entered them', 403)
    }

    const updated = await prisma.employee.update({
      where: { id },
      data: { bankVerified: true, bankVerifiedBy: userId, bankVerifiedAt: new Date() },
    })

    await prisma.auditLog.create({
      data: {
        tenantId, userId, action: 'BANK_DETAILS_VERIFIED', entityType: 'employee', entityId: id,
        newValue: { bankName: employee.bankName },
      },
    })

    return toSafeEmployee(updated)
  },

  // Reinstating people (and moving reports on archive) is built on the MongoDB API only
  async reinstate(_id: string, _tenantId: string, _by: string): Promise<any> {
    throw new AppError('Reinstating people is available on the new database only', 501)
  },

  async archive(id: string, tenantId: string, archivedBy: string, reason: string, _opts: { newManagerId?: string; lastWorkingDay?: string } = {}) {
    const employee = await employeeRepository.findById(id, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)
    if (!employee.active) throw new AppError('Employee is already archived', 400)

    const archived = await employeeRepository.archive(id, archivedBy, reason)
    // Archived people are signed out everywhere
    await prisma.refreshToken.updateMany({ where: { userId: employee.userId, revokedAt: null }, data: { revokedAt: new Date() } })

    await prisma.auditLog.create({ data: { tenantId, userId: archivedBy, action: 'EMPLOYEE_ARCHIVED', entityType: 'employee', entityId: id, newValue: { reason } } })

    await eventBus.publish(tenantId, 'employee.archived', {
      employeeId: id,
      archivedBy,
      reason,
    })

    return toSafeEmployee(archived)
  },

  async addSkill(employeeId: string, tenantId: string, data: AddSkillDto) {
    const employee = await employeeRepository.findById(employeeId, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)

    const skill = await prisma.skill.findFirst({ where: { id: data.skillId, skillType: { tenantId } }, select: { id: true } })
    if (!skill) throw new AppError('Skill not found', 404)
    if (data.skillLevelId) {
      const level = await prisma.skillLevel.findFirst({ where: { id: data.skillLevelId, skillId: data.skillId }, select: { id: true } })
      if (!level) throw new AppError('Skill level not found', 404)
    }
    return employeeRepository.addSkill(employeeId, data)
  },

  async removeSkill(skillId: string, employeeId: string, tenantId: string) {
    const employee = await employeeRepository.findById(employeeId, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)
    await employeeRepository.removeSkill(skillId, employeeId)
  },

  async addResumeLine(employeeId: string, tenantId: string, data: AddResumeLineDto) {
    const employee = await employeeRepository.findById(employeeId, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)
    return employeeRepository.addResumeLine(employeeId, data)
  },

  async updateResumeLine(id: string, employeeId: string, tenantId: string, data: Partial<AddResumeLineDto>) {
    const employee = await employeeRepository.findById(employeeId, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)
    return employeeRepository.updateResumeLine(id, employeeId, data)
  },

  async removeResumeLine(id: string, employeeId: string, tenantId: string) {
    const employee = await employeeRepository.findById(employeeId, tenantId)
    if (!employee) throw new AppError('Employee not found', 404)
    await employeeRepository.removeResumeLine(id, employeeId)
  },

  async getSkillTypes(tenantId: string) {
    return employeeRepository.listSkillTypes(tenantId)
  },
}

// ─── Login access (who can sign in, with which roles) ─────────────────────────
const randomPassword = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = crypto.randomBytes(14)
  const body = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
  return body.slice(0, 4) + '-' + body.slice(4, 9) + '-' + body.slice(9) + '7'
}

export const accessService = {
  async get(employeeId: string, tenantId: string) {
    const emp = await prisma.employee.findFirst({
      where: { id: employeeId, tenantId },
      select: { user: { select: { id: true, email: true, active: true, passwordHash: true, mustChangePassword: true, lastLoginAt: true, googleSub: true, mfaEnabled: true, hrScopeUnitIds: true, userRoles: { select: { role: { select: { name: true } } } } } } },
    })
    if (!emp) throw new AppError('Employee not found', 404)
    const u = emp.user
    return {
      email: u.email, loginEnabled: u.active && (!!u.passwordHash || !!u.googleSub), active: u.active, hasPassword: !!u.passwordHash,
      googleLinked: !!u.googleSub, mfaEnabled: u.mfaEnabled, mustChangePassword: u.mustChangePassword, lastLoginAt: u.lastLoginAt,
      roles: u.userRoles.map((r) => r.role.name),
      hrScopeUnitIds: u.hrScopeUnitIds ?? [],
    }
  },

  // HR (and system admins) decide who can sign in and with which roles; a temporary password must be changed at first sign-in
  async set(employeeId: string, actor: { tenantId: string; userId: string; roleIds: string[] }, body: { roles?: string[]; loginEnabled?: boolean; password?: 'generate' | string; hrScopeUnitIds?: string[] }) {
    const [emp, current, catalogue] = await Promise.all([
      prisma.employee.findFirst({ where: { id: employeeId, tenantId: actor.tenantId }, select: { userId: true, employmentStatus: true } }),
      prisma.userRole.findMany({ where: { user: { employee: { id: employeeId } }, role: { tenantId: actor.tenantId } }, select: { id: true, role: { select: { name: true } } } }),
      prisma.role.findMany({ where: { tenantId: actor.tenantId }, select: { id: true, name: true } }),
    ])
    if (!emp) throw new AppError('Employee not found', 404)
    const isSys = actor.roleIds.includes('system_admin')
    const self = emp.userId === actor.userId
    const currentNames = current.map((c) => c.role.name)

    let roles = body.roles
    if (roles) {
      roles = [...new Set(['employee', ...roles])]
      // Only system admins hand out or take away system or compliance roles
      const sensitive = ['system_admin', 'compliance_officer']
      const touched = sensitive.filter((r) => roles!.includes(r) !== currentNames.includes(r))
      if (touched.length && !isSys) throw new AppError('Only a system administrator can change system or compliance roles', 403)
      if (self && currentNames.some((r) => ['hr_admin', 'system_admin'].includes(r) && !roles!.includes(r))) throw new AppError('You cannot remove your own admin access', 400)
    }
    if (body.loginEnabled === false && self) throw new AppError('You cannot disable your own login', 400)
    // HR Business Partner: only a System admin limits an HR admin to departments (empty = the whole company)
    if (body.hrScopeUnitIds) {
      if (!isSys) throw new AppError('Only a system administrator sets which departments an HR admin looks after', 403)
      if (self) throw new AppError('You cannot limit your own access', 400)
      const ids = [...new Set(body.hrScopeUnitIds)]
      if (ids.length && (await prisma.orgUnit.count({ where: { tenantId: actor.tenantId, id: { in: ids } } })) !== ids.length) throw new AppError('Department not found', 404)
      await prisma.user.update({ where: { id: emp.userId }, data: { hrScopeUnitIds: ids } })
      await prisma.auditLog.create({ data: { tenantId: actor.tenantId, userId: actor.userId, action: 'HR_SCOPE_CHANGED', entityType: 'employee', entityId: employeeId, newValue: { departments: ids } } })
      clearHrScope(emp.userId)
    }
    if (emp.employmentStatus === 'terminated' && body.loginEnabled) throw new AppError('This person has left; their login cannot be enabled', 400)

    let issuedPassword: string | undefined
    if (body.password) {
      if (self) throw new AppError('Change your own password from Security', 400)
      issuedPassword = body.password === 'generate' ? randomPassword() : body.password
      if (!(issuedPassword.length >= 10 && /[A-Za-z]/.test(issuedPassword) && /\d/.test(issuedPassword))) throw new AppError('Use at least 10 characters with a letter and a number', 400)
    }

    // Role changes, the user update, ending their sessions and the audit row: one statement, one round trip
    const now = new Date().toISOString()
    const remove = roles ? current.filter((c) => !roles!.includes(c.role.name)).map((c) => c.id) : []
    const add = roles ? catalogue.filter((r) => roles!.includes(r.name) && !currentNames.includes(r.name)) : []
    const passwordHash = issuedPassword ? await bcrypt.hash(issuedPassword, 12) : null
    const endSessions = !!(roles || issuedPassword || body.loginEnabled === false)
    await insertRows({
      user_roles: add.map((r) => ({ id: crypto.randomUUID(), userId: emp.userId, roleId: r.id, scopeType: 'org', validFrom: now, delegatedBy: actor.userId, createdAt: now })),
      audit_logs: [{ id: crypto.randomUUID(), tenantId: actor.tenantId, userId: actor.userId, action: 'ACCESS_CHANGED', entityType: 'employee', entityId: employeeId,
        oldValue: { roles: currentNames }, newValue: { roles: roles ?? currentNames, loginEnabled: body.loginEnabled, passwordIssued: !!issuedPassword }, createdAt: now }],
    }, [
      ...(remove.length ? [{ sql: 'DELETE FROM user_roles WHERE id = ANY($1::text[]) RETURNING 1', params: [remove] }] : []),
      ...(body.loginEnabled !== undefined || passwordHash ? [{
        sql: 'UPDATE users SET active = COALESCE($1::boolean, active), "passwordHash" = COALESCE($2::text, "passwordHash"), "mustChangePassword" = CASE WHEN $2::text IS NULL THEN "mustChangePassword" ELSE true END, "updatedAt" = now() WHERE id = $3 RETURNING 1',
        params: [body.loginEnabled ?? null, passwordHash, emp.userId],
      }] : []),
      ...(endSessions ? [{ sql: 'UPDATE refresh_tokens SET "revokedAt" = now() WHERE "userId" = $1 AND "revokedAt" IS NULL RETURNING 1', params: [emp.userId] }] : []),
    ])
    const view = await this.get(employeeId, actor.tenantId)
    return { ...view, ...(issuedPassword && { temporaryPassword: issuedPassword }) }
  },
}

// Org chart: the whole company as a reporting tree, for everyone in it. Only public fields (name, title, department,
// location, photo) are returned; `canOpen` mirrors canAccessProfile (self, hr_admin, or someone below you in the
// reporting line), so the page links only to profiles the viewer may open.
export const orgChartService = {
  async get(user: AccessUser) {
    const [rows, units] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId: user.tenantId, active: true, employmentStatus: { not: 'terminated' } },
        select: {
          id: true, firstName: true, lastName: true, managerId: true, orgUnitId: true, hireDate: true,
          orgUnit: { select: { name: true } }, jobPosition: { select: { title: true } }, workLocation: { select: { name: true } },
          user: { select: { avatarUrl: true } },
        },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      }),
      prisma.orgUnit.findMany({ where: { tenantId: user.tenantId, active: true }, select: { id: true, name: true, parentId: true, type: true }, orderBy: { name: 'asc' } }),
    ])
    const ids = new Set(rows.map((r) => r.id))
    // A manager who left (inactive) leaves their reports at the top of the chart instead of hanging off nothing
    const managerOf = new Map(rows.map((r) => [r.id, r.managerId && ids.has(r.managerId) ? r.managerId : null]))
    const below = new Set<string>()
    if (user.employeeId) {
      const kids = new Map<string, string[]>()
      for (const [id, m] of managerOf) if (m) kids.set(m, [...(kids.get(m) ?? []), id])
      const stack = [...(kids.get(user.employeeId) ?? [])]
      while (stack.length) { const id = stack.pop()!; if (!below.has(id)) { below.add(id); stack.push(...(kids.get(id) ?? [])) } }
    }
    const isHR = user.roleIds.some((r) => ['hr_admin', 'system_admin', 'payroll_admin'].includes(r))
    return {
      people: rows.map((r) => ({
        id: r.id,
        name: `${r.firstName} ${r.lastName === '-' ? '' : r.lastName}`.trim(),
        title: r.jobPosition?.title ?? null,
        department: r.orgUnit?.name ?? null,
        departmentId: r.orgUnitId,
        location: r.workLocation?.name ?? null,
        avatarUrl: r.user?.avatarUrl ?? null,
        managerId: managerOf.get(r.id) ?? null,
        isMe: r.id === user.employeeId,
        canOpen: isHR || r.id === user.employeeId || below.has(r.id),
      })),
      departments: units,
    }
  },
}
