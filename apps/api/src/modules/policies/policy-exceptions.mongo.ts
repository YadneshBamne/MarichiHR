import mongoose from 'mongoose'
import crypto from 'crypto'
import { notify, userIdsWithRole } from '../../infrastructure/notifications/notify'

// Approved policy exceptions have an end date: the daily job warns the person (and HR) a week before it, and marks it expired the day after, so nobody relies on one that has ended.
// MongoDB API only. Each warning is sent once (remembered in policy_exception_meta).
const col = (n: string) => mongoose.connection.collection(n)
const day = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d }

export async function policyExceptionRun(tenantId: string) {
  const today = day(), soon = new Date(today.getTime() + 7 * 86_400_000)
  let sent = 0, expired = 0
  const who = async (employeeId: string) => ((await col('employees').findOne({ _id: employeeId as any, tenantId } as any, { projection: { userId: 1 } })) as any)?.userId as string | undefined
  const titleOf = async (policyId: string) => ((await col('policies').findOne({ _id: policyId as any, tenantId } as any, { projection: { title: 1 } })) as any)?.title ?? 'a policy'

  // a week to go: tell the person and HR once
  const ending: any[] = await col('policy_exceptions').find({ tenantId, status: 'approved', endDate: { $gte: today, $lte: soon } } as any).toArray()
  for (const x of ending) {
    const claimed = await col('policy_exception_meta').updateOne({ _id: x._id, warned: { $ne: true } } as any, { $set: { tenantId, warned: true } }, { upsert: true }).then((r) => r.upsertedCount + r.modifiedCount > 0).catch(() => false)
    if (!claimed) continue
    const uid = await who(x.employeeId)
    const end = x.endDate.toISOString().slice(0, 10)
    const policy = await titleOf(x.policyId)
    await notify({ tenantId, userIds: [...(uid ? [uid] : []), ...(await userIdsWithRole(tenantId, 'hr_admin'))], type: 'policy.exception.ending', title: 'A policy exception ends soon', body: `The exception for “${policy}” ends on ${end}.`, link: '/policies?tab=exceptions', entityType: 'policy_exception', entityId: x._id })
    sent++
  }
  // ended: no longer in force
  const done: any[] = await col('policy_exceptions').find({ tenantId, status: 'approved', endDate: { $lt: today } } as any).toArray()
  for (const x of done) {
    const r = await col('policy_exceptions').updateOne({ _id: x._id, status: 'approved' } as any, { $set: { status: 'expired' } })
    if (!r.modifiedCount) continue
    const uid = await who(x.employeeId)
    if (uid) await notify({ tenantId, userIds: [uid], type: 'policy.exception.expired', title: 'A policy exception has ended', body: `The exception for “${await titleOf(x.policyId)}” is over, so the policy applies to you again.`, link: '/policies?tab=exceptions', entityType: 'policy_exception', entityId: x._id })
    await col('audit_logs').insertOne({ _id: crypto.randomUUID() as any, tenantId, userId: null, action: 'POLICY_EXCEPTION_EXPIRED', entityType: 'policy_exception', entityId: x._id, createdAt: new Date() } as any)
    expired++
  }
  return sent + expired
}
