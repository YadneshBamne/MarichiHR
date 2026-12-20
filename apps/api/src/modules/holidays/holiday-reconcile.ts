import { prisma } from '../../infrastructure/database/prisma'
import { notify } from '../../infrastructure/notifications/notify'
import { AppError } from '../../shared/utils/AppError'
import { holidayMap, holidaysBetween, holidayTargetOf, calendarApplies } from '../../shared/utils/holidays'
import { optionalPickDays } from '../../shared/utils/optional-holidays'
import { workDaysOf } from '../attendance/policy.service'
import { computeWorkingDays } from '../leave/leave.service'
import { dayLockedForPayroll } from '../attendance/attendance.service'

// A holiday changes what a day means for people who are already booked or marked: refuse it inside a locked period, and after it is saved
// take the days back off leave that counted them, and clear the "absent" marks the nightly job put on that day.
export async function assertHolidayDatesOpen(tenantId: string, dates: Date[]) {
  for (const d of dates) {
    if (await dayLockedForPayroll(tenantId, d)) throw new AppError(`${d.toISOString().slice(0, 10)} is inside a period that is locked for payroll, so its holidays cannot be changed. Unlock the period first.`, 409, 'HOLIDAY_PERIOD_LOCKED')
  }
}

export async function reconcileHoliday(tenantId: string, date: Date, cal: { countryCode: string | null; workLocationId: string | null }) {
  const day = date.toISOString().slice(0, 10)
  let leaveRecounted = 0, absencesCleared = 0
  // 1. leave (pending or approved) that spans the day: recount without it and give the days back
  const reqs = await prisma.leaveRequest.findMany({ where: { employee: { tenantId }, status: { in: ['pending', 'approved'] }, startDate: { lte: date }, endDate: { gte: date } }, include: { leaveType: { select: { name: true } } } })
  for (const r of reqs as any[]) {
    if (r.hours) continue // hourly leave stays as asked
    const who = await holidayTargetOf(r.employeeId)
    if (!calendarApplies(cal, who)) continue
    const [rows, picks, wd] = await Promise.all([holidaysBetween(tenantId, r.startDate, r.endDate), optionalPickDays(tenantId, r.employeeId, r.startDate, r.endDate), workDaysOf(r.employeeId)])
    const off = holidayMap(rows, who)
    for (const [d, n] of picks) if (!off.has(d)) off.set(d, n)
    const total = computeWorkingDays(r.startDate, r.endDate, r.startHalf ?? undefined, r.endHalf ?? undefined, off, wd)
    const back = Math.round((r.totalDays - total) * 100) / 100
    if (back <= 0) continue
    await prisma.leaveRequest.update({ where: { id: r.id }, data: { totalDays: total, lwpDays: Math.min(r.lwpDays ?? 0, total) } })
    await prisma.leaveBalance.updateMany({ where: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId }, data: r.status === 'approved' ? { usedDays: { decrement: back } } : { pendingDays: { decrement: back } } })
    await prisma.auditLog.create({ data: { tenantId, userId: null, action: 'LEAVE_RECOUNTED_HOLIDAY', entityType: 'leave_request', entityId: r.id, newValue: { date: day, daysReturned: back, totalDays: total } as any } })
    const u = await prisma.employee.findFirst({ where: { id: r.employeeId, tenantId }, select: { userId: true } })
    if (u) await notify({ tenantId, userIds: [u.userId], type: 'leave.recounted', title: 'Your leave was recounted', body: `${day} is now a public holiday, so ${back} day${back === 1 ? '' : 's'} of your ${r.leaveType?.name ?? 'leave'} went back to your balance.`, link: '/leave', entityType: 'leave_request', entityId: r.id })
    leaveRecounted++
  }
  // 2. absences the nightly job marked on that day (never ones a person or HR entered)
  const abs = await prisma.attendanceRecord.findMany({ where: { date, status: 'absent', source: 'system', isLocked: false, employee: { tenantId } }, select: { id: true, employeeId: true } })
  for (const a of abs) {
    if (!calendarApplies(cal, await holidayTargetOf(a.employeeId))) continue
    await prisma.attendanceRecord.delete({ where: { id: a.id } })
    absencesCleared++
  }
  if (leaveRecounted || absencesCleared) await prisma.auditLog.create({ data: { tenantId, userId: null, action: 'HOLIDAY_RECONCILED', entityType: 'holiday', entityId: day, newValue: { leaveRecounted, absencesCleared } as any } })
  return { leaveRecounted, absencesCleared }
}
