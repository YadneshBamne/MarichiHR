import mongoose from 'mongoose'

// The test company (MongoDB API only). Other companies' developers and testers try the integration API here without touching real data: a company
// marked `sandbox` keeps a saved copy of itself (collection sandbox_baseline), and every night everything in it goes back to that copy, so
// whatever people tried, added or broke is gone by morning. It never sends email, WhatsApp, text or phone alerts. Only a company whose slug starts
// with "marichihr-sandbox" and that has a saved copy can be reset, so a real company can never be wiped by mistake.
const db = () => mongoose.connection.db!
const baseline = () => db().collection('sandbox_baseline')
// never touched by the reset itself: the saved copy, the job timetable, the company record (put back separately), sessions and one-time links
const KEEP = new Set(['sandbox_baseline', 'job_runs', 'tenants', 'refresh_tokens', 'password_resets'])
const CHUNK = 100
const SLUG = /^marichihr-sandbox/

async function load(tenantId: string) {
  const t: any = await db().collection('tenants').findOne({ _id: tenantId } as any)
  if (!t) throw new Error('No such company')
  if (!t.sandbox || !SLUG.test(String(t.slug))) throw new Error('This company is not a sandbox')
  return t
}
const collections = async () => (await db().listCollections().toArray()).map((c) => c.name).filter((n) => !KEEP.has(n) && !n.startsWith('system.'))
const ids = async (name: string, filter: object) => (await db().collection(name).find(filter as any).project({ _id: 1 }).toArray()).map((r) => r._id as unknown as string)

// What belongs to the company. Most records carry the company id; leave, attendance and similar records belong through the person
// (employeeId or userId) or through their parent (a leave request, a payroll run, a payslip). `extra` adds ids from the saved copy, so
// records of people added or removed since still count.
async function scope(tenantId: string, extra: { employees?: string[]; users?: string[]; leave?: string[]; cycles?: string[]; slips?: string[] } = {}) {
  const employees = [...new Set([...(await ids('employees', { tenantId })), ...(extra.employees ?? [])])]
  const users = [...new Set([...(await ids('users', { tenantId })), ...(extra.users ?? [])])]
  const leave = [...new Set([...(await ids('leave_requests', { employeeId: { $in: employees } })), ...(extra.leave ?? [])])]
  const cycles = [...new Set([...(await ids('payroll_cycles', { tenantId })), ...(extra.cycles ?? [])])]
  const slips = [...new Set([...(await ids('payslips', { payrollCycleId: { $in: cycles } })), ...(extra.slips ?? [])])]
  return { $or: [{ tenantId }, { employeeId: { $in: employees } }, { userId: { $in: users } }, { leaveRequestId: { $in: leave } }, { payrollCycleId: { $in: cycles } }, { payslipId: { $in: slips } }] }
}

// Save the company as it is now (run once the sandbox has been set up)
export async function snapshotSandbox(tenantId: string) {
  const t = await load(tenantId)
  await baseline().deleteMany({ tenantId })
  const filter = await scope(tenantId)
  let docs = 0
  for (const name of await collections()) {
    const rows = await db().collection(name).find(filter as any).toArray()
    for (let i = 0; i < rows.length; i += CHUNK) await baseline().insertOne({ _id: `${tenantId}|${name}|${i / CHUNK}` as any, tenantId, coll: name, docs: rows.slice(i, i + CHUNK) })
    docs += rows.length
  }
  await baseline().insertOne({ _id: `${tenantId}|tenant` as any, tenantId, coll: 'tenants', docs: [t], savedAt: new Date() })
  return { docs }
}

// Put the company back to the saved copy
export async function resetSandbox(tenantId: string) {
  await load(tenantId)
  const saved: any[] = await baseline().find({ tenantId } as any).toArray()
  const tenantCopy = saved.find((b) => b.coll === 'tenants')?.docs?.[0]
  if (!tenantCopy) throw new Error('No saved copy to go back to')
  const of = (coll: string) => saved.filter((b) => b.coll === coll).flatMap((b) => b.docs) as any[]
  const filter = await scope(tenantId, { employees: of('employees').map((d) => d._id), users: of('users').map((d) => d._id), leave: of('leave_requests').map((d) => d._id), cycles: of('payroll_cycles').map((d) => d._id), slips: of('payslips').map((d) => d._id) })
  const sessionOf = [...(await ids('users', { tenantId })), ...of('users').map((d) => d._id)]
  let removed = 0, restored = 0
  for (const name of await collections()) {
    removed += (await db().collection(name).deleteMany(filter as any)).deletedCount
    const rows = of(name)
    if (rows.length) { await db().collection(name).insertMany(rows, { ordered: false }); restored += rows.length }
  }
  await db().collection('tenants').replaceOne({ _id: tenantId } as any, tenantCopy)
  await db().collection('refresh_tokens').deleteMany({ userId: { $in: sessionOf } } as any) // everyone is signed out
  return { removed, restored }
}

// The nightly job: every sandbox company that has a saved copy
export async function sandboxReset() {
  const list: any[] = await db().collection('tenants').find({ sandbox: true } as any).project({ _id: 1, slug: 1 }).toArray()
  const out: Record<string, unknown> = {}
  for (const t of list) {
    if (!SLUG.test(String(t.slug)) || !(await baseline().findOne({ _id: `${t._id}|tenant` } as any))) continue
    try { out[t.slug] = await resetSandbox(String(t._id)) } catch (e: any) { out[t.slug] = `failed: ${String(e?.message ?? e).slice(0, 120)}` }
  }
  return out
}
