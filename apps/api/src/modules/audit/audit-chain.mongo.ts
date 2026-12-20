import mongoose from 'mongoose'
import crypto from 'crypto'

// Tamper evidence for the audit log (MongoDB API). Every few minutes the job "seals" new entries: each gets the next number and a hash made from
// its own content plus the hash of the entry before. Changing or removing a sealed entry breaks the chain, and the Audit page checks it on request.
// Entries are kept 7 years; the oldest sealed ones are then removed and the hash of the last removed one becomes the new starting point.
// Honest limits: an entry written and changed within the few minutes before it is sealed is not covered, and someone with full database access could
// rebuild the whole chain; the check proves the log was not quietly edited through the application or a partial edit.
const logs = () => mongoose.connection.collection('audit_logs')
const heads = () => mongoose.connection.collection('audit_chain')
export const RETENTION_YEARS = 7

const stable = (v: unknown): string => {
  if (v instanceof Date) return JSON.stringify(v.toISOString())
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}`
  return JSON.stringify(v === undefined ? null : v)
}
export const entryHash = (prev: string, e: any) => crypto.createHash('sha256').update(prev + stable({ id: String(e._id), tenantId: e.tenantId, userId: e.userId ?? null, action: e.action, entityType: e.entityType, entityId: e.entityId ?? null, oldValue: e.oldValue ?? null, newValue: e.newValue ?? null, createdAt: e.createdAt })).digest('hex')

export async function sealAudit(tenantId: string) {
  let head: any = await heads().findOne({ _id: tenantId as any })
  if (!head) { await heads().insertOne({ _id: tenantId as any, count: 0, lastHash: '', anchorHash: '', purged: 0 } as any).catch(() => null); head = await heads().findOne({ _id: tenantId as any }) }
  let sealed = 0
  for (;;) {
    const batch: any[] = await logs().find({ tenantId, seal: { $exists: false } } as any).sort({ createdAt: 1, _id: 1 }).limit(500).toArray()
    if (!batch.length) break
    for (const e of batch) {
      const n = head.count + 1
      const hash = entryHash(head.lastHash, e)
      // claim the next number: if another run got there first, stop quietly
      const r = await heads().updateOne({ _id: tenantId as any, count: head.count } as any, { $set: { count: n, lastHash: hash } })
      if (!r.modifiedCount) return sealed
      await logs().updateOne({ _id: e._id } as any, { $set: { seal: { n, prev: head.lastHash, hash } } })
      head = { ...head, count: n, lastHash: hash }
      sealed++
    }
  }
  return sealed
}

// Entries older than the retention period are removed from the start of the chain; the hash of the last removed one becomes the anchor
export async function purgeOldAudit(tenantId: string) {
  const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - RETENTION_YEARS)
  const head: any = await heads().findOne({ _id: tenantId as any })
  if (!head) return 0
  const old: any[] = await logs().find({ tenantId, 'seal.n': { $exists: true }, createdAt: { $lt: cutoff } } as any).sort({ 'seal.n': 1 }).limit(1000).toArray()
  // only an unbroken run from the first remaining entry
  let expect = head.purged + 1, last: any = null
  const ids: any[] = []
  for (const e of old) { if (e.seal.n !== expect) break; ids.push(e._id); last = e; expect++ }
  if (!ids.length) return 0
  await logs().deleteMany({ _id: { $in: ids } } as any)
  await heads().updateOne({ _id: tenantId as any }, { $set: { anchorHash: last.seal.hash }, $inc: { purged: ids.length } })
  return ids.length
}

export async function auditChainRun(tenantId: string) { return (await sealAudit(tenantId)) + (await purgeOldAudit(tenantId)) }

export async function verifyAudit(tenantId: string) {
  const head: any = await heads().findOne({ _id: tenantId as any })
  const pending = await logs().countDocuments({ tenantId, seal: { $exists: false } } as any)
  if (!head || head.count === 0) return { intact: true, sealed: 0, pending, problems: [] as { n: number | null; id: string | null; why: string }[], since: null as string | null }
  const problems: { n: number | null; id: string | null; why: string }[] = []
  let prev = head.anchorHash || '', expect = head.purged + 1, seen = 0, firstAt: Date | null = null
  const cur = logs().find({ tenantId, 'seal.n': { $exists: true } } as any).sort({ 'seal.n': 1 })
  for await (const e of cur as any) {
    seen++
    firstAt = firstAt ?? e.createdAt
    if (e.seal.n !== expect) { problems.push({ n: expect, id: null, why: `entries ${expect} to ${e.seal.n - 1} are missing (removed)` }); expect = e.seal.n }
    if (e.seal.prev !== prev) problems.push({ n: e.seal.n, id: String(e._id), why: 'does not follow the entry before it' })
    if (entryHash(e.seal.prev, e) !== e.seal.hash) problems.push({ n: e.seal.n, id: String(e._id), why: 'its content was changed after it was written' })
    prev = e.seal.hash; expect++
    if (problems.length >= 10) break
  }
  if (problems.length < 10 && (expect - 1 !== head.count || prev !== head.lastHash)) problems.push({ n: null, id: null, why: expect - 1 < head.count ? 'the newest entries are missing (removed)' : 'the end of the log does not match its record' })
  return { intact: problems.length === 0, sealed: head.count - head.purged, pending, problems, since: firstAt ? firstAt.toISOString() : null }
}

if (require.main === module) {
  const a = { _id: 'x', tenantId: 't', action: 'A', entityType: 'e', createdAt: new Date('2026-01-01') }
  console.assert(entryHash('', a) === entryHash('', { ...a }), 'same entry, same hash')
  console.assert(entryHash('', a) !== entryHash('', { ...a, action: 'B' }), 'a changed entry changes the hash')
  console.assert(entryHash('p', a) !== entryHash('q', a), 'the hash depends on the entry before')
  console.log('audit chain ok')
}
