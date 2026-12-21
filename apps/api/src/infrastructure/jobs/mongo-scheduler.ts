import mongoose from 'mongoose'
import { CronExpressionParser } from 'cron-parser'

// The MongoDB API's scheduler. It keeps its timetable in the database (collection job_runs), not in Redis, so a Redis hiccup or limit can never stop the
// nightly jobs. Every 30 seconds it looks at each job's cron pattern (UTC): if the latest slot has not been claimed yet, one server claims it
// (an atomic update, so several servers never run the same slot) and runs the job for every active company. A job seen for the first time only records its
// slot and waits for the next one (so switching the scheduler on never fires every job at once). Jobs run one after another. All jobs are idempotent.
type JobDef = { pattern: string; run: (tenantId?: string) => Promise<unknown> }
const runs = () => mongoose.connection.collection('job_runs')

export const latestSlot = (pattern: string, now = new Date()) => CronExpressionParser.parse(pattern, { currentDate: now, tz: 'UTC' }).prev().toDate()
export const nextSlot = (pattern: string, now = new Date()) => CronExpressionParser.parse(pattern, { currentDate: now, tz: 'UTC' }).next().toDate()

// Claim the latest slot of one job. true = this server runs it now. The first time a job is seen it is only recorded, not run.
export async function claim(name: string, pattern: string, now = new Date()): Promise<boolean> {
  const slot = latestSlot(pattern, now)
  try { await runs().insertOne({ _id: name as any, lastSlot: slot, firstSeen: now }); return false } catch (e: any) { if (e?.code !== 11000) throw e }
  const r = await runs().updateOne({ _id: name as any, lastSlot: { $lt: slot } }, { $set: { lastSlot: slot, startedAt: now } })
  return r.modifiedCount === 1
}

export function startMongoScheduler(jobs: Record<string, JobDef>, names: string[]) {
  let chain: Promise<unknown> = Promise.resolve()
  const running = new Set<string>()
  const runJob = (name: string) => {
    if (running.has(name)) return
    running.add(name)
    chain = chain.then(async () => {
      try {
        const result = await jobs[name].run()
        console.log(`[cron] ${name}:`, JSON.stringify(result))
        await runs().updateOne({ _id: name as any }, { $set: { lastRunAt: new Date(), lastResult: JSON.stringify(result).slice(0, 500), lastError: null } })
      } catch (e: any) {
        console.error(`[cron] ${name} failed:`, e?.message)
        await runs().updateOne({ _id: name as any }, { $set: { lastRunAt: new Date(), lastError: String(e?.message ?? e).slice(0, 300) } }).catch(() => null)
      } finally { running.delete(name) }
    })
  }
  const tick = async () => {
    for (const name of names) {
      try { if (await claim(name, jobs[name].pattern)) runJob(name) } catch (e: any) { console.error(`[cron] ${name} could not be checked:`, e?.message) }
    }
  }
  setTimeout(tick, 15_000).unref()
  setInterval(tick, 30_000).unref()
  console.log(`✓ Jobs         : database scheduler started, ${names.length} jobs`)
}

if (require.main === module) {
  const noon = new Date('2026-03-04T12:34:00Z')
  console.assert(latestSlot('*/10 * * * *', noon).toISOString() === '2026-03-04T12:30:00.000Z', 'latest ten-minute slot')
  console.assert(latestSlot('30 0 * * *', noon).toISOString() === '2026-03-04T00:30:00.000Z', 'latest daily slot')
  console.assert(nextSlot('30 0 * * *', noon).toISOString() === '2026-03-05T00:30:00.000Z', 'next daily slot')
  console.log('mongo scheduler ok')
}
