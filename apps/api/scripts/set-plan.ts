// Operator tool: set a company's plan and add-ons (billing is not built, so only MarichiHR changes plans).
//   node -r dotenv/config -r ts-node/register/transpile-only scripts/set-plan.ts <slug> <plan> [addon,addon] [--dry]
// Uses MONGO_URI and MONGODB_DB from the environment: check them before running.
import mongoose from 'mongoose'
import { PLANS, entitlements } from '../src/modules/company/plans.catalog'

async function main() {
  const [slug, plan, addonArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const dry = process.argv.includes('--dry')
  if (!slug || !plan) throw new Error('Usage: set-plan.ts <slug> <plan> [addon,addon] [--dry]')
  if (!PLANS.some((p: any) => p.key === plan)) throw new Error(`Unknown plan "${plan}". Plans: ${PLANS.map((p: any) => p.key).join(', ')}`)
  const addons = (addonArg ?? '').split(',').map((a) => a.trim()).filter(Boolean)
  await mongoose.connect(process.env.MONGO_URI!, { dbName: process.env.MONGODB_DB })
  const col = mongoose.connection.collection('tenants')
  const t: any = await col.findOne({ slug })
  if (!t) throw new Error(`No company with slug "${slug}" in database ${process.env.MONGODB_DB}`)
  const allowed = entitlements(plan, addons).apps as string[]
  const modules = (t.modules ?? []).filter((m: string) => allowed.includes(m))
  console.log(`${t.name}: ${t.plan ?? 'none'} + [${(t.addons ?? []).join(', ')}]  ->  ${plan} + [${addons.join(', ')}]; apps kept: ${modules.join(', ') || 'none'}`)
  if (!dry) {
    await col.updateOne({ _id: t._id }, { $set: { plan, addons, modules } })
    await mongoose.connection.collection('audit_logs').insertOne({ _id: require('crypto').randomUUID() as any, tenantId: t._id, userId: null, action: 'PLAN_CHANGED', entityType: 'tenant', entityId: t._id, oldValue: { plan: t.plan ?? null, addons: t.addons ?? [] }, newValue: { plan, addons, by: 'MarichiHR' }, createdAt: new Date() })
    console.log('Done. It applies within a minute (plan cache).')
  }
  await mongoose.disconnect()
}
main().catch((e) => { console.error(e.message); process.exit(1) })
