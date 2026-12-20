import { leaveRepository } from './leave.repository'
import { notify, userIdOfEmployee, userIdsWithRole } from '../../infrastructure/notifications/notify'
import { creditLeave } from './credits.service'
import { startApproval, actOnApproval, closeApproval } from '../approvals/approvals.service'
import { ApplyLeaveDto, ApproveLeaveDto, RejectLeaveDto, LeaveAllocationRequestDto, ManualAllocationDto } from './leave.types'
import { AppError } from '../../shared/utils/AppError'
import { eventBus } from '../../infrastructure/events/eventBus'
import { prisma } from '../../infrastructure/database/prisma'
import { normaliseDateInput, businessToday } from '../../shared/utils/businessDate'

export const LEAVE_APPROVAL_SLA_HOURS = 24

// Explicit whitelist of configurable leave-type columns (never spread a request body into Prisma)
const LEAVE_TYPE_FIELDS = [
  'name', 'category', 'isPaid', 'isStatutory', 'statutoryCountry', 'accrualType', 'accrualAmount', 'accrualDayOfMonth', 'tenureSlabs',
  'carryForward', 'carryForwardMax', 'carryForwardExpiryMonths', 'allowNegative', 'allowOverBalance', 'encashable', 'encashMaxDays', 'halfDayAllowed',
  'hourlyAllowed', 'leaveUnit', 'approvalLevels', 'requiresHrForStatutory', 'attachmentRequiredAfterDays', 'sandwichRule',
] as const
function pickLeaveTypeFields(body: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const k of LEAVE_TYPE_FIELDS) if (body[k] !== undefined) out[k] = body[k]
  return out
}
import { AccessUser, assertCanApprove, assertProfileAccess, hrAdminsFor } from '../../shared/utils/access'
import { DEFAULT_WORK_DAYS, isoWeekday, workDaysOf } from '../attendance/policy.service'
import { consistent } from './leave.schema'
import { holidayMap, holidaysBetween, holidayTargetOf } from '../../shared/utils/holidays'
import { optionalPickDays } from '../../shared/utils/optional-holidays'
import { leaveExtras } from './leave-extras.service'
import { assertStatutoryFloor, statutoryFloor } from './leave-rules'

// Working days in the range (the person's working week, Monday to Friday unless the company changed it) minus their (mandatory) public holidays
export function computeWorkingDays(startDate: Date, endDate: Date, startHalf?: string, endHalf?: string, holidays: Map<string, string> = new Map(), workDays: Set<number> = new Set(DEFAULT_WORK_DAYS)): number {
  let days = 0
  const current = new Date(startDate)

  while (current <= endDate) {
    if (workDays.has(isoWeekday(current)) && !holidays.has(current.toISOString().slice(0, 10))) {
      days++
    }
    current.setUTCDate(current.getUTCDate() + 1)
  }

  if (startHalf || endHalf) {
    if (startHalf && endHalf && startDate.getTime() === endDate.getTime()) {
      days = 0.5
    } else {
      if (startHalf) days -= 0.5
      if (endHalf) days -= 0.5
    }
  }

  return Math.max(0, days)
}

const BACKDATE_DAYS = 30
const CANCEL_NOTICE_DAYS = 2 // approved leave starting sooner than this (or already started) is cancelled by the manager, not by the person
const ymd = (d: Date) => d.toISOString().slice(0, 10)

// One person cannot hold two pending or approved requests for the same days. A morning and an afternoon half day on one date,
// or two hourly requests on one date, are not an overlap.
async function assertNoOwnOverlap(employeeId: string, data: ApplyLeaveDto, start: Date, end: Date) {
  const rows = await prisma.leaveRequest.findMany({ where: { employeeId, status: { in: ['pending', 'approved'] }, startDate: { lte: end }, endDate: { gte: start } }, select: { startDate: true, endDate: true, startHalf: true, endHalf: true, hours: true, status: true } })
  const oneDay = start.getTime() === end.getTime()
  for (const r of rows) {
    const sameDay = oneDay && r.startDate.getTime() === r.endDate.getTime()
    const halves = sameDay && !!data.startHalf && !!r.startHalf && data.startHalf !== r.startHalf
    const hourly = sameDay && data.hours != null && r.hours != null
    if (halves || hourly) continue
    throw new AppError(`You already have ${r.status} leave from ${ymd(r.startDate)} to ${ymd(r.endDate)} that overlaps these dates. Change the dates or cancel that request first.`, 409, 'LEAVE_OVERLAP')
  }
}

// Tell the person's manager (or HR when there is no manager); best effort
async function tellManager(tenantId: string, employeeId: string, n: { type: string; title: string; body: string; link: string; requestId: string; eventId?: string }) {
  try {
    const e = await prisma.employee.findUnique({ where: { id: employeeId }, select: { managerId: true } })
    const to = e?.managerId ? [await userIdOfEmployee(tenantId, e.managerId)] : await hrAdminsFor(tenantId, employeeId)
    await notify({ tenantId, userIds: to.filter(Boolean) as string[], type: n.type, title: n.title, body: n.body, link: n.link, entityType: 'leave_request', entityId: n.requestId, ...(n.eventId && { eventId: n.eventId }) })
  } catch { /* best effort */ }
}

export const leaveService = {
  async listTypes(tenantId: string) {
    return leaveRepository.listTypes(tenantId)
  },

  // ─── Leave-type configuration (HR) ──────────────────────────
  async listAllTypes(tenantId: string) {
    const types = await prisma.leaveType.findMany({ where: { tenantId }, orderBy: [{ active: 'desc' }, { name: 'asc' }] })
    // Each statutory type carries its country's legal minimum, so the page can show it
    return Promise.all(types.map(async (t) => ({ ...t, statutoryMinimum: await statutoryFloor(tenantId, t) })))
  },

  async createType(tenantId: string, userId: string, body: any) {
    const dup = await prisma.leaveType.findFirst({ where: { tenantId, code: body.code }, select: { id: true } })
    if (dup) throw new AppError(`Leave type code ${body.code} already exists`, 409)
    await assertStatutoryFloor(tenantId, { category: body.category, isStatutory: !!body.isStatutory, statutoryCountry: body.statutoryCountry ?? null, accrualAmount: body.accrualAmount ?? null })
    const created = await prisma.leaveType.create({ data: { ...pickLeaveTypeFields(body), code: body.code, name: body.name, category: body.category, tenantId } })
    await prisma.auditLog.create({ data: { tenantId, userId, action: 'LEAVE_TYPE_CREATED', entityType: 'leave_type', entityId: created.id, newValue: created as any } })
    return created
  },

  async updateType(tenantId: string, userId: string, id: string, body: any) {
    const existing = await prisma.leaveType.findFirst({ where: { id, tenantId } })
    if (!existing) throw new AppError('Leave type not found', 404)
    const data = pickLeaveTypeFields(body)
    if (!consistent({ ...existing, ...data } as any)) throw new AppError('Accruing leave types need an accrual amount above 0', 400)
    await assertStatutoryFloor(tenantId, { ...existing, ...data } as any)
    if (body.active !== undefined) Object.assign(data, { active: body.active, archivedAt: body.active ? null : new Date() })
    const updated = await prisma.leaveType.update({ where: { id: existing.id }, data })
    await prisma.auditLog.create({
      data: { tenantId, userId, action: body.active === false ? 'LEAVE_TYPE_ARCHIVED' : 'LEAVE_TYPE_UPDATED', entityType: 'leave_type', entityId: id, oldValue: existing as any, newValue: updated as any },
    })
    return updated
  },

  async getBalances(employeeId: string) {
    return leaveRepository.getBalances(employeeId)
  },

  async getEmployeeBalances(employeeId: string, user: AccessUser) {
    await assertProfileAccess(user, employeeId)
    return leaveRepository.getBalances(employeeId)
  },

  // opts.limitBackdating: employees may apply up to 30 days back (HR and system admins are not limited; the web route sets it)
  async applyLeave(employeeId: string, tenantId: string, data: ApplyLeaveDto, opts: { limitBackdating?: boolean } = {}) {
    const leaveType = await prisma.leaveType.findFirst({
      where: { id: data.leaveTypeId, tenantId, active: true },
    })
    if (!leaveType) throw new AppError('Leave type not found', 404)

    const startDate = normaliseDateInput(data.startDate)
    const endDate = normaliseDateInput(data.endDate)

    if (startDate > endDate) throw new AppError('Start date cannot be after end date', 400)
    // A person on their way out cannot take leave after their last working day
    const leaving = await prisma.employee.findUnique({ where: { id: employeeId }, select: { exitDate: true } })
    if (leaving?.exitDate && endDate.getTime() > leaving.exitDate.getTime()) throw new AppError(`Your last working day is ${leaving.exitDate.toISOString().slice(0, 10)}, so leave cannot run past it.`, 400, 'LEAVE_AFTER_EXIT')
    if (opts.limitBackdating && startDate.getTime() < (await businessToday(tenantId)).getTime() - BACKDATE_DAYS * 86_400_000) {
      throw new AppError(`Leave can be applied for up to ${BACKDATE_DAYS} days back. For an earlier date, ask HR to add it.`, 400, 'LEAVE_TOO_OLD')
    }
    await assertNoOwnOverlap(employeeId, data, startDate, endDate)

    await leaveExtras.assertNoBlackout(tenantId, employeeId, data.leaveTypeId, startDate, endDate)
    if (data.attachmentDocumentId) await leaveExtras.assertOwnDocument(tenantId, employeeId, data.attachmentDocumentId)
    const [holidayRows, target] = await Promise.all([holidaysBetween(tenantId, startDate, endDate), holidayTargetOf(employeeId)])
    const daysOff = holidayMap(holidayRows, target)
    for (const [d, name] of await optionalPickDays(tenantId, employeeId, startDate, endDate)) if (!daysOff.has(d)) daysOff.set(d, name) // optional holidays this person picked
    let totalDays = computeWorkingDays(startDate, endDate, data.startHalf, data.endHalf, daysOff, await workDaysOf(employeeId))
    // Hourly leave: some hours on one working day (8 hours = 1 day)
    if (data.hours != null) {
      if (!leaveType.hourlyAllowed) throw new AppError(`${leaveType.name} cannot be taken by the hour`, 400)
      if (data.startDate !== data.endDate || data.startHalf || data.endHalf) throw new AppError('Hourly leave is for one day', 400)
      if (totalDays > 0) totalDays = Math.round((data.hours / 8) * 100) / 100
    }
    if (totalDays <= 0) throw new AppError('No working days in that range (your days off and public holidays do not count)', 400)

    const lwpDays = leaveType.isPaid ? 0 : totalDays

    // Beyond the balance: blocked only when the type says so; otherwise the approver decides paid or unpaid
    let shortfallDays = 0
    if (leaveType.isPaid && !leaveType.allowNegative) {
      const balance = await leaveRepository.getBalance(employeeId, data.leaveTypeId)
      const available = balance ? balance.balanceDays - balance.usedDays - balance.pendingDays : 0
      if (available < totalDays && leaveType.allowOverBalance) shortfallDays = Math.round((totalDays - Math.max(0, available)) * 100) / 100
      else if (available < totalDays) {
        throw new AppError(
          `Insufficient leave balance. Available: ${available} days, Requested: ${totalDays} days`,
          400
        )
      }
    }

    if (leaveType.attachmentRequiredAfterDays && totalDays > leaveType.attachmentRequiredAfterDays) {
      if (!data.attachmentDocumentId) {
        throw new AppError(
          `Attach a certificate: ${leaveType.name} leave of more than ${leaveType.attachmentRequiredAfterDays} days needs one`,
          400
        )
      }
    }

    const request = await leaveRepository.createRequest(employeeId, data, totalDays, lwpDays, shortfallDays)

    await leaveRepository.updateBalance(employeeId, data.leaveTypeId, { pendingDays: totalDays })

    const slaDeadline = new Date(Date.now() + LEAVE_APPROVAL_SLA_HOURS * 3_600_000)

    await leaveRepository.createApproval(
      request.id,
      request.employee.manager?.id || employeeId,
      1,
      'pending',
      undefined,
      slaDeadline
    )

    await startApproval(tenantId, 'leave', request.id, employeeId, { leaveTypeId: data.leaveTypeId, days: totalDays })

    await eventBus.publish(tenantId, 'leave.request.submitted', {
      leaveRequestId: request.id,
      employeeId,
      leaveTypeId: data.leaveTypeId,
      leaveTypeName: leaveType.name,
      totalDays,
      startDate: data.startDate,
      endDate: data.endDate,
      managerId: request.employee.manager?.id,
    })

    // Teammates already off on these dates: a heads-up for the person and their manager, never a block
    return { ...request, overlaps: await leaveExtras.overlaps(tenantId, employeeId, startDate, endDate) }
  },

  async approveLeave(requestId: string, user: AccessUser, dto: ApproveLeaveDto, opts: { override?: boolean } = {}) {
    const { tenantId } = user
    const request = await leaveRepository.findRequestById(requestId)
    if (!request || request.employee.tenantId !== tenantId) throw new AppError('Leave request not found', 404)
    if (!user.employeeId) throw new AppError('Only employees with an employee record can approve requests', 403)
    const approverId = user.employeeId
    if (request.status !== 'pending') throw new AppError(`Leave request is already ${request.status}`, 400)
    // With an approval chain, an approval before the last level only moves the request on
    const step = await actOnApproval(user, 'leave', requestId, request.employeeId, true, dto.comments, opts)
    if (!step.final) return leaveRepository.findRequestById(requestId)

    await leaveRepository.updateRequestStatus(requestId, 'approved')
    // Days beyond the balance: unpaid → they become LWP for payroll; paid (default) → the balance goes negative and HR is told
    const short = request.shortfallDays ?? 0
    const unpaidShort = short > 0 && dto.shortfall === 'unpaid' ? short : 0
    if (unpaidShort) await prisma.leaveRequest.update({ where: { id: requestId }, data: { lwpDays: unpaidShort } })
    if (short > 0 && !unpaidShort) {
      const hrs = (await userIdsWithRole(tenantId, 'hr_admin')).filter((x) => x !== user.userId)
      await notify({ tenantId, userIds: hrs, type: 'leave.over_balance', title: `Leave approved beyond the balance: ${request.employee.firstName} ${request.employee.lastName}`, body: `${request.leaveType.name}: ${short} day${short === 1 ? '' : 's'} over, approved as paid. Top up the balance under Leave balances if this is right.`, link: `/employees/${request.employeeId}?tab=leave`, entityType: 'leave_request', entityId: requestId })
    }
    await leaveRepository.createApproval(requestId, approverId, 1, 'approved', dto.comments)
    await prisma.auditLog.create({ data: { tenantId, userId: user.userId, action: 'LEAVE_APPROVED', entityType: 'leave_request', entityId: requestId, newValue: { employeeId: request.employeeId, leaveType: request.leaveType.name, days: request.totalDays, comments: dto.comments ?? null } } })

    await leaveRepository.updateBalance(request.employeeId, request.leaveTypeId, {
      pendingDays: -request.totalDays,
      usedDays: request.totalDays - unpaidShort,
    })

    await eventBus.publish(tenantId, 'leave.request.approved', {
      leaveRequestId: requestId,
      employeeId: request.employeeId,
      approvedBy: approverId,
      leaveTypeName: request.leaveType.name,
      totalDays: request.totalDays,
      startDate: request.startDate,
      endDate: request.endDate,
    })

    return leaveRepository.findRequestById(requestId)
  },

  async rejectLeave(requestId: string, user: AccessUser, dto: RejectLeaveDto, opts: { override?: boolean } = {}) {
    const { tenantId } = user
    const request = await leaveRepository.findRequestById(requestId)
    if (!request || request.employee.tenantId !== tenantId) throw new AppError('Leave request not found', 404)
    if (!user.employeeId) throw new AppError('Only employees with an employee record can reject requests', 403)
    const approverId = user.employeeId
    if (request.status !== 'pending') throw new AppError(`Leave request is already ${request.status}`, 400)
    if (!dto.comments) throw new AppError('Rejection reason is required', 400)
    await actOnApproval(user, 'leave', requestId, request.employeeId, false, dto.comments, opts)

    await leaveRepository.updateRequestStatus(requestId, 'rejected')
    await leaveRepository.createApproval(requestId, approverId, 1, 'rejected', dto.comments)
    await prisma.auditLog.create({ data: { tenantId, userId: user.userId, action: 'LEAVE_REJECTED', entityType: 'leave_request', entityId: requestId, newValue: { employeeId: request.employeeId, leaveType: request.leaveType.name, days: request.totalDays, reason: dto.comments } } })

    await leaveRepository.updateBalance(request.employeeId, request.leaveTypeId, {
      pendingDays: -request.totalDays,
    })

    await eventBus.publish(tenantId, 'leave.request.rejected', {
      leaveRequestId: requestId,
      employeeId: request.employeeId,
      rejectedBy: approverId,
      reason: dto.comments,
    })

    return leaveRepository.findRequestById(requestId)
  },

  // The person cancels their own pending request at any time, and approved leave that starts more than 2 days from now. Approved leave that starts
  // sooner (or has started) is cancelled by their manager or HR: asking tells the manager, who cancels it with this same call (user = the manager).
  async cancelLeave(requestId: string, employeeId: string, tenantId: string, user: AccessUser) {
    const request = await leaveRepository.findRequestById(requestId)
    if (!request || request.employee.tenantId !== tenantId) throw new AppError('Leave request not found', 404)
    const own = request.employeeId === employeeId
    if (!own) {
      await assertCanApprove(user, request.employeeId, tenantId, { entityType: 'leave_request', entityId: requestId })
    }
    if (!['pending', 'approved'].includes(request.status)) {
      throw new AppError(`Cannot cancel a ${request.status} leave request`, 400)
    }
    const who = `${request.employee.firstName} ${request.employee.lastName}`
    const what = `${request.leaveType.name}: ${ymd(request.startDate)} to ${ymd(request.endDate)}`
    if (own && request.status === 'approved') {
      const lead = (request.startDate.getTime() - (await businessToday(tenantId)).getTime()) / 86_400_000
      if (lead <= CANCEL_NOTICE_DAYS) {
        await tellManager(tenantId, employeeId, { type: 'leave.cancel_requested', title: `${who} asks to cancel approved leave`, body: `${what}. It starts within ${CANCEL_NOTICE_DAYS} days or has started, so only you or HR can cancel it.`, link: '/leave?tab=calendar', requestId, eventId: `leave-cancel-ask:${requestId}` })
        throw new AppError(`This leave starts within ${CANCEL_NOTICE_DAYS} days or has already started, so your manager has to cancel it. We have told them.`, 409, 'MANAGER_MUST_CANCEL')
      }
    }

    const prevStatus = request.status
    await leaveRepository.updateRequestStatus(requestId, 'cancelled')
    await closeApproval(tenantId, 'leave', requestId)

    if (prevStatus === 'pending') {
      await leaveRepository.updateBalance(request.employeeId, request.leaveTypeId, {
        pendingDays: -request.totalDays,
      })
    } else if (prevStatus === 'approved') {
      await leaveRepository.updateBalance(request.employeeId, request.leaveTypeId, {
        usedDays: -request.totalDays,
      })
    }

    await prisma.auditLog.create({ data: { tenantId, userId: user.userId, action: 'LEAVE_CANCELLED', entityType: 'leave_request', entityId: requestId, newValue: { employeeId: request.employeeId, was: prevStatus, by: own ? 'employee' : 'manager_or_hr' } } })
    if (own && prevStatus === 'approved') await tellManager(tenantId, employeeId, { type: 'leave.cancelled', title: `${who} cancelled approved leave`, body: `${what}. The days went back to their balance.`, link: '/leave?tab=calendar', requestId })
    if (!own) {
      const to = await userIdOfEmployee(tenantId, request.employeeId)
      if (to) await notify({ tenantId, userIds: [to], type: 'leave.cancelled_by_manager', title: 'Your leave was cancelled', body: `${what} was cancelled by your manager or HR. The days went back to your balance.`, link: '/leave', entityType: 'leave_request', entityId: requestId })
    }

    return leaveRepository.findRequestById(requestId)
  },

  async listMyRequests(employeeId: string, query: any) {
    return leaveRepository.listRequests(employeeId, {
      status: query.status,
      page: parseInt(query.page) || 1,
      limit: parseInt(query.limit) || 25,
    })
  },

  async listPendingApprovals(approverId: string, tenantId: string, isHR: boolean) {
    if (isHR) {
      return leaveRepository.listPendingForHR(tenantId)
    }
    return leaveRepository.listPendingForManager(approverId)
  },

  async getTeamCalendar(managerId: string, startDate: string, endDate: string) {
    return leaveRepository.getTeamLeaveCalendar(
      managerId,
      normaliseDateInput(startDate),
      normaliseDateInput(endDate)
    )
  },

  async requestAllocation(employeeId: string, tenantId: string, data: LeaveAllocationRequestDto) {
    const leaveType = await prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, tenantId, active: true }, select: { id: true } })
    if (!leaveType) throw new AppError('Leave type not found', 404)
    return leaveRepository.createAllocationRequest(employeeId, data)
  },

  async approveAllocationRequest(id: string, user: AccessUser, approvedDays: number, note?: string) {
    const { tenantId } = user
    const request = await leaveRepository.findAllocationRequestById(id)
    if (!request || request.employee.tenantId !== tenantId) throw new AppError('Allocation request not found', 404)
    if (!user.employeeId) throw new AppError('Only employees with an employee record can approve requests', 403)
    const approverId = user.employeeId
    await assertCanApprove(user, request.employeeId, tenantId, { entityType: 'leave_allocation_request', entityId: id })
    if (request.status !== 'pending') throw new AppError('Request already processed', 400)
    if (typeof approvedDays !== 'number' || !Number.isFinite(approvedDays) || approvedDays <= 0) {
      throw new AppError('Approved days must be a positive number', 400)
    }

    // Claim the request first so two approvers can never both credit it
    const claimed = await prisma.leaveAllocationRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'approved', approverId, approvedDays, approvalNote: note, actionedAt: new Date() } })
    if (!claimed.count) throw new AppError('Request already processed', 400)
    const allocation = await leaveRepository.createAllocation({
      employeeId: request.employeeId,
      leaveTypeId: request.leaveTypeId,
      daysAllocated: approvedDays,
      validFrom: new Date().toISOString(),
      reason: `Allocation request approved: ${request.reason}`,
    }, approverId)
    await prisma.leaveAllocationRequest.update({ where: { id }, data: { resultingAllocationId: allocation.id } })
    await leaveRepository.updateBalance(request.employeeId, request.leaveTypeId, {
      balanceDays: approvedDays,
    })
    const userId = await userIdOfEmployee(tenantId, request.employeeId)
    if (userId) await notify({ tenantId, userIds: [userId], type: 'leave.allocation.approved', title: `${request.leaveType.name}: ${approvedDays} day${approvedDays === 1 ? '' : 's'} added`, body: note ? `Your request was approved: ${note}` : 'Your allocation request was approved.', link: '/leave', eventId: `alloc:${id}` })

    return leaveRepository.findAllocationRequestById(id)
  },

  async rejectAllocationRequest(id: string, user: AccessUser, note: string) {
    const { tenantId } = user
    const request = await leaveRepository.findAllocationRequestById(id)
    if (!request || request.employee.tenantId !== tenantId) throw new AppError('Allocation request not found', 404)
    if (!user.employeeId) throw new AppError('Only employees with an employee record can reject requests', 403)
    const approverId = user.employeeId
    await assertCanApprove(user, request.employeeId, tenantId, { entityType: 'leave_allocation_request', entityId: id })
    if (request.status !== 'pending') throw new AppError('Request already processed', 400)

    const claimed = await prisma.leaveAllocationRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'rejected', approverId, approvalNote: note, actionedAt: new Date() } })
    if (!claimed.count) throw new AppError('Request already processed', 400)
    const userId = await userIdOfEmployee(tenantId, request.employeeId)
    if (userId) await notify({ tenantId, userIds: [userId], type: 'leave.allocation.rejected', title: `${request.leaveType.name} request not approved`, body: note || 'Your allocation request was rejected.', link: '/leave', eventId: `alloc:${id}` })
    return leaveRepository.findAllocationRequestById(id)
  },

  async manualAllocation(tenantId: string, data: ManualAllocationDto, approvedBy: string) {
    const employee = await prisma.employee.findFirst({ where: { id: data.employeeId, tenantId }, select: { id: true } })
    if (!employee) throw new AppError('Employee not found', 404)
    const leaveType = await prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, tenantId }, select: { id: true } })
    if (!leaveType) throw new AppError('Leave type not found', 404)

    const allocation = await leaveRepository.createAllocation(data, approvedBy)
    await leaveRepository.updateBalance(data.employeeId, data.leaveTypeId, {
      balanceDays: data.daysAllocated,
    })
    return allocation
  },

  async listAllocations(employeeId: string, user: AccessUser) {
    await assertProfileAccess(user, employeeId)
    return leaveRepository.listAllocations(employeeId)
  },

  // Monthly accruals and annual lump sums due today (see credits.service); safe to re-run
  async runMonthlyAccrual(tenantId: string) {
    const r = await creditLeave(tenantId)
    return r.monthly + r.lumpSum
  },

  // Hourly job: a pending level-1 approval past its deadline is escalated once to HR and the skip-level manager
  async runSlaEscalation(tenantId: string) {
    const overdue = await prisma.leaveApproval.findMany({
      where: {
        action: 'pending', escalatedAt: null, deadlineAt: { lt: new Date() },
        leaveRequest: { status: 'pending', employee: { tenantId } },
      },
      include: {
        leaveRequest: {
          include: { employee: { select: { id: true, firstName: true, lastName: true, manager: { select: { managerId: true } } } } },
        },
      },
    })
    for (const a of overdue) {
      const claimed = await prisma.leaveApproval.updateMany({ where: { id: a.id, escalatedAt: null }, data: { escalatedAt: new Date() } })
      if (!claimed.count) continue
      const emp = a.leaveRequest.employee
      await eventBus.publish(tenantId, 'leave.approval.escalated', {
        leaveRequestId: a.leaveRequestId,
        employeeId: emp.id,
        employeeName: `${emp.firstName} ${emp.lastName}`,
        approverId: a.approverId,
        skipLevelManagerId: emp.manager?.managerId ?? null,
        slaHours: LEAVE_APPROVAL_SLA_HOURS,
      })
    }
    return overdue.length
  },
}
