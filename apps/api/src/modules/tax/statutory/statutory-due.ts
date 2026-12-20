import mongoose from 'mongoose'
import { notify, userIdsWithRole } from '../../../infrastructure/notifications/notify'
import { BUILDERS } from './index'

// When each monthly return is due, and a daily reminder for the returns not filed yet (MongoDB API).
// The usual dates: Zambia (ZRA PAYE, NAPSA, NHIMA) the 10th of the next month, Kenya (KRA PAYE) the 9th, Nigeria (PAYE) the 10th.
export const DUE_DAY: Record<string, number> = { kra_p10: 9 }
export const dueDayOf = (key: string) => DUE_DAY[key] ?? 10
export const dueOn = (periodEnd: Date | string, key: string) => {
  const d = new Date(periodEnd)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, dueDayOf(key)))
}
const DAY = 86_400_000
const dstr = (d: Date) => d.toISOString().slice(0, 10)
const todayUtc = () => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())) }
export const daysLeft = (due: Date, now = todayUtc()) => Math.round((due.getTime() - now.getTime()) / DAY) // negative = late

// Daily job: three days before, on the day, and weekly once late. Each notice goes out once (the id makes it safe to run again).
export async function statutoryDue(only?: string) {
  const col = (n: string) => mongoose.connection.collection(n)
  const since = new Date(Date.now() - 200 * DAY)
  const cycles: any[] = await col('payroll_cycles').find({ ...(only && { tenantId: only }), status: { $in: ['disbursed', 'locked'] }, offCycle: { $ne: true }, payPeriodEnd: { $gte: since } } as any).toArray()
  const country = new Map<string, string>()
  let sent = 0
  for (const c of cycles) {
    if (!country.has(c.tenantId)) country.set(c.tenantId, ((await col('tenants').findOne({ _id: c.tenantId } as any, { projection: { primaryCountry: 1 } })) as any)?.primaryCountry ?? '')
    const builders = BUILDERS.filter((b) => b.country === country.get(c.tenantId))
    if (!builders.length) continue
    const filed: any[] = await col('statutory_filings').find({ tenantId: c.tenantId, cycleId: c._id } as any).toArray()
    const who = [...new Set([...(await userIdsWithRole(c.tenantId, 'payroll_admin')), ...(await userIdsWithRole(c.tenantId, 'compliance_officer'))])]
    if (!who.length) continue
    const month = new Date(c.payPeriodEnd).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    for (const b of builders) {
      if (filed.some((f) => f.key === b.key)) continue
      const due = dueOn(c.payPeriodEnd, b.key), left = daysLeft(due)
      let stage: string | null = null, title = '', body = ''
      if (left >= 1 && left <= 3) { stage = 'soon'; title = `${b.authority} return for ${month} is due in ${left} day${left > 1 ? 's' : ''}`; body = `Due on ${dstr(due)}. Download the file from the payroll run, file it, and record the reference.` }
      else if (left === 0) { stage = 'today'; title = `${b.authority} return for ${month} is due today`; body = 'File it today and record the reference on the payroll run.' }
      else if (left < 0) { const late = -left; stage = `late-${Math.floor((late - 1) / 7)}`; title = `${b.authority} return for ${month} is late`; body = `It was due on ${dstr(due)} (${late} day${late > 1 ? 's' : ''} ago). Late filing can cost penalties: file it and record the reference.` }
      if (!stage) continue
      await notify({ tenantId: c.tenantId, userIds: who, type: 'tax.filing_due', title, body, link: `/payroll/cycles/${c._id}`, entityType: 'payroll_cycle', entityId: c._id, eventId: `${c._id}:${b.key}:${stage}` })
      sent++
    }
  }
  return sent
}

if (require.main === module) {
  console.assert(dstr(dueOn('2026-12-31', 'napsa_zm')) === '2027-01-10', 'ZM December return is due 10 January')
  console.assert(dstr(dueOn('2026-01-31', 'kra_p10')) === '2026-02-09', 'Kenya is the 9th')
  console.assert(daysLeft(new Date('2027-01-10T00:00:00Z'), new Date('2027-01-07T00:00:00Z')) === 3 && daysLeft(new Date('2027-01-10T00:00:00Z'), new Date('2027-01-12T00:00:00Z')) === -2, 'days left / late')
  console.log('statutory-due self-check done')
}
