import { Queue, Worker } from 'bullmq'
import { redis, QUEUE_PREFIX } from '../cache/redis'
import { prisma } from '../database/prisma'
import { dispatchEvent } from '../events/handlers'
import { enqueueEvent } from '../events/eventBus'
import { leaveService } from '../../modules/leave/leave.service'
import { contractService } from '../../modules/employees/contracts.service'
import { attendanceService } from '../../modules/attendance/attendance.service'
import { announcementService } from '../../modules/announcements/announcements.service'
import { applyDuePositionChanges } from '../../modules/employees/record.service'
import { sendExpiryReminders } from '../../modules/employees/documents.service'
import { sendRequestReminders } from '../../modules/employees/requests.service'
import { autoYearEnd } from '../../modules/leave/yearend.service'
import { publishPeopleDates } from '../../modules/automation/automation.service'
import { retryWebhooks } from '../../modules/automation/integrations.service'
import { leaveExtras } from '../../modules/leave/leave-extras.service'
import { leaveAttendanceCheck } from '../../modules/leave/leave-rules'
import { declarationWindowJob } from '../../modules/tax/tax-notices.service'

import { attendanceExtras } from '../../modules/attendance/attendance-extras.service'
// Optionally only companies that installed a given app
const activeTenants = (app?: string) => prisma.tenant.findMany({ where: { active: true, ...(app && { modules: { has: app } }) }, select: { id: true } })

// Scheduled runs cover every active tenant; a manual run (POST /system/jobs/:name/run) only the caller's tenant
async function perTenant(only: string | undefined, fn: (tenantId: string) => Promise<unknown>, app?: string) {
  const out: Record<string, unknown> = {}
  for (const t of only ? [{ id: only }] : await activeTenants(app)) out[t.id] = await fn(t.id)
  return out
}

// Cron patterns are UTC. Every job is idempotent, so a manual run or a retry never double-applies.
export const JOBS: Record<string, { pattern: string; description: string; run: (tenantId?: string) => Promise<unknown> }> = {
  'events-sweep': {
    pattern: '*/10 * * * *',
    description: 'Re-dispatch domain events that were never enqueued or whose handlers failed; publish scheduled announcements',
    run: async (tenantId) => {
      if (process.env.DB_PROVIDER === 'mongo') {
        // The in-process pump delivers pending events; this puts failed ones (under 10 tries) back in its queue
        const { DomainEvent } = require('../mongo/mongo')
        const back = (await DomainEvent.updateMany({ ...(tenantId && { tenantId }), status: 'failed', retryCount: { $lt: 10 } }, { $set: { status: 'pending' } })).modifiedCount
        const announced = await announcementService.publishDue()
        if (announced) console.log(`[cron] events-sweep: ${announced} scheduled announcement(s) published`)
        return back
      }
      const stale = await prisma.domainEvent.findMany({
        where: {
          ...(tenantId && { tenantId }),
          OR: [
            { status: 'pending', createdAt: { lt: new Date(Date.now() - 2 * 60_000) } },
            { status: 'failed', retryCount: { lt: 10 } },
          ],
        },
        select: { id: true },
        take: 500,
      })
      for (const e of stale) await enqueueEvent(e.id)
      // Scheduled announcements that just went live notify their audience
      const announced = await announcementService.publishDue()
      if (announced) console.log(`[cron] events-sweep: ${announced} scheduled announcement(s) published`)
      return stale.length
    },
  },
  'webhook-retry': {
    pattern: '*/5 * * * *',
    description: 'Retry failed webhook deliveries whose backoff has passed (up to 6 attempts)',
    run: (t) => retryWebhooks(t),
  },
  'people-dates': {
    pattern: '30 4 * * *',
    description: 'Birthdays, work anniversaries and probation endings for automation rules and webhooks that listen to them',
    run: (t) => perTenant(t, (id) => publishPeopleDates(id)),
  },
  'leave-sla-escalation': {
    pattern: '15 * * * *',
    description: 'Escalate leave approvals that are past their SLA deadline',
    run: (t) => perTenant(t, (id) => leaveService.runSlaEscalation(id), 'leave'),
  },
  'absent-marking': {
    pattern: '30 0 * * *',
    description: 'Mark working days with no attendance or approved leave as absent (last 3 business days)',
    run: (t) => perTenant(t, async (id) => (await attendanceService.markAbsences(id)).marked, 'attendance'),
  },
  'contracts': {
    pattern: '0 1 * * *',
    description: 'Activate contracts on their start date, expire them after their end date, alert 30 days before expiry',
    run: async (t) => ({
      activated: await contractService.runAutoActivateCron(t),
      expired: await contractService.runAutoExpireCron(t),
      alerted: await contractService.runExpiryAlertCron(t),
    }),
  },
  'position-changes': {
    pattern: '10 1 * * *',
    description: 'Apply future-dated position changes (department, manager, position, location) whose day has come',
    run: (t) => perTenant(t, (id) => applyDuePositionChanges(id)),
  },
  'document-expiry': {
    pattern: '0 6 * * *',
    description: 'Remind the person and HR 30 days, 7 days and on the day a document or ID expires (once each)',
    run: (t) => perTenant(t, (id) => sendExpiryReminders(id)),
  },
  'request-reminders': {
    pattern: '15 5 * * *',
    description: 'Profile requests: remind the person the day before the due date, and weekly while it is overdue',
    run: (t) => perTenant(t, (id) => sendRequestReminders(id)),
  },
  'leave-year-end': {
    pattern: '30 1 * * *',
    description: 'On the first day of the leave year, carry forward, encash and lapse the leave left from the year that ended (once)',
    run: (t) => perTenant(t, (id) => autoYearEnd(id), 'leave'),
  },
  'absence-flags': {
    pattern: '45 2 * * *',
    description: 'Tell HR when someone\'s unapproved absences this month reach their attendance policy\'s threshold (once a month per person)',
    run: (t) => perTenant(t, (id) => attendanceExtras.absenceFlags(id), 'attendance'),
  },
  'leave-attendance-check': {
    pattern: '15 2 * * *',
    description: 'Approved leave on a day the person clocked in becomes a task for their manager to correct (last 7 days, once per day)',
    run: (t) => perTenant(t, (id) => leaveAttendanceCheck(id), 'leave'),
  },
  'carry-forward-expiry': {
    pattern: '45 1 * * *',
    description: 'Carried-forward leave not used within the leave type\'s expiry window lapses (once per person and type)',
    run: (t) => perTenant(t, (id) => leaveExtras.expireCarryForward(id), 'leave'),
  },
  'declaration-window': {
    pattern: '0 5 * * *',
    description: 'Tax declaration window: tells everyone when it opens and reminds people who have not submitted 3 days before it closes (each once)',
    run: (t) => perTenant(t, (id) => declarationWindowJob(id), 'payroll'),
  },
  'geomark-purge': {
    pattern: '20 3 * * *',
    description: 'Deletes clock-in proof photos older than each company\'s retention period (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/geomark/geomark.mongo.router').purgeGeomark(t) : 0),
  },
  'tracking-purge': {
    pattern: '40 3 * * *',
    description: 'Deletes GPS points older than each company\'s retention period and closes sessions left open (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/tracking/tracking.mongo.router').purgeTracking(t) : 0),
  },
  'tracking-watch': {
    pattern: '*/5 * * * *',
    description: 'Field tracking: tells the manager (HR when there is none) when someone has stopped reporting their location, once per silence (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/tracking/tracking.mongo.router').trackingWatch(t) : 0),
  },
  'helpdesk-maintenance': {
    pattern: '10 * * * *',
    description: 'Helpdesk: tickets resolved for 7 days close by themselves; a ticket past its response target is flagged and HR is told once (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/helpdesk/helpdesk.mongo.router').helpdeskMaintenance(t) : 0),
  },
  'backup-nightly': {
    pattern: '30 22 * * *',
    description: 'Backup: the whole database is copied, compressed and encrypted into private storage every night, and the newest 14 days are kept (MongoDB API)',
    run: async () => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/backup/backup.mongo').backupNightly() : 0),
  },
  'sandbox-reset': {
    pattern: '0 21 * * *',
    description: 'The test company: everything in it goes back to its saved copy every night, so nothing people tried there lasts (MongoDB API)',
    run: async () => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/sandbox/sandbox.mongo').sandboxReset() : 0),
  },
  'audit-seal': {
    pattern: '*/10 * * * *',
    description: 'Audit log: new entries are sealed into a hash chain so any later change or removal is detected; entries older than 7 years are removed (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/audit/audit-chain.mongo').auditChainRun(t) : 0),
  },
  'grievance-retention': {
    pattern: '40 3 * * *',
    description: 'Grievances: cases closed longer ago than the company keeps them (7 years unless a System admin changed it) are deleted with their messages and files (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/grievances/grievance-extras.mongo.router').grievanceRetentionRun(t) : 0),
  },
  'policy-exception-expiry': {
    pattern: '50 5 * * *',
    description: 'Policies: an approved exception is flagged to the person and HR a week before it ends, and marked expired once it has (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/policies/policy-exceptions.mongo').policyExceptionRun(t) : 0),
  },
  'statutory-due': {
    pattern: '30 6 * * *',
    description: 'Tax returns: reminds Payroll and Compliance three days before, on the day, and weekly once late, until each monthly return is recorded as filed (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/tax/statutory/statutory-due').statutoryDue(t) : 0),
  },
  'notify-held': {
    pattern: '*/10 * * * *',
    description: 'Notifications: WhatsApp and phone alerts held for quiet hours are sent once the hours end (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../notifications/notify.held').sendHeld(t) : 0),
  },
  'goal-reminders': {
    pattern: '0 5 * * *',
    description: 'Goals: a deadline within 3 days or passed, a goal waiting 3 days for acceptance, and an agreed goal whose cycle ended without a review each get one reminder a day (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/performance/performance.extras.mongo').goalReminders(t) : 0),
  },
  'appraisal-reminders': {
    pattern: '15 5 * * *',
    description: 'Appraisals: a peer who has not answered 3 days after being asked gets one reminder (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/performance/appraisal.mongo.router').appraisalReminders(t) : 0),
  },
  'probation-reminders': {
    pattern: '30 5 * * *',
    description: 'Probation: HR and the manager are told 30 days and 7 days before someone\'s probation ends, once each (MongoDB API)',
    run: async (t) => (process.env.DB_PROVIDER === 'mongo' ? require('../../modules/employees/confirmation.mongo.router').probationReminders(t) : 0),
  },
  'exit-last-day': {
    pattern: '25 * * * *',
    description: 'Offboarding: after the last working day the exiting person\'s sign-in ends (HR can restore it) and leave asked for after that day is called off; a sign-off open over 3 days gets a reminder to its owner, at most once a day. Hourly so every timezone flips on time; idempotent',
    run: (t) => perTenant(t, (id) => require('../../modules/exits/exits.service').exitsService.lastDay(id), 'exits'),
  },
  'leave-accrual': {
    pattern: '0 2 * * *',
    description: 'Leave credits due: monthly accrual (once per person, type and month) and yearly lump sums (once per leave year, pro-rated for joiners)',
    run: (t) => perTenant(t, (id) => leaveService.runMonthlyAccrual(id), 'leave'),
  },
}

// Upstash bills every Redis command. Idle workers wait in one blocking call of up to 5 min (a new job wakes them at
// once) and check for stalled jobs every 5 min, instead of BullMQ's defaults of 5 s and 30 s: ~50x fewer commands.
const IDLE_CHEAP = { drainDelay: 300, stalledInterval: 300_000 }

let cronQueue: Queue | null = null
const workers: Worker[] = []

export function getCronQueue() {
  if (!cronQueue) cronQueue = new Queue('cron', { connection: redis, prefix: QUEUE_PREFIX })
  return cronQueue
}

// JOBS_ONLY=name,name registers just those cron jobs (the MongoDB API runs only the jobs of the modules ported to it)
const only = () => (process.env.JOBS_ONLY ? new Set(process.env.JOBS_ONLY.split(',').map((x) => x.trim()).filter(Boolean)) : null)
const active = () => Object.entries(JOBS).filter(([name]) => !only() || only()!.has(name))

export const activeJobNames = () => active().map(([n]) => n)

export async function startJobs() {
  // MongoDB API: the timetable lives in the database (no Redis), see mongo-scheduler.ts
  if (process.env.DB_PROVIDER === 'mongo') return require('./mongo-scheduler').startMongoScheduler(JOBS, activeJobNames())
  if (process.env.DB_PROVIDER !== 'mongo') workers.push(new Worker('domain-events', async (job) => dispatchEvent(job.data.eventId), { connection: redis, prefix: QUEUE_PREFIX, concurrency: 5, ...IDLE_CHEAP }))
  workers.push(
    new Worker(
      'cron',
      async (job) => {
        const def = JOBS[job.name]
        if (!def) throw new Error(`Unknown job ${job.name}`)
        const result = await def.run()
        console.log(`[cron] ${job.name}:`, JSON.stringify(result))
        return result
      },
      { connection: redis, prefix: QUEUE_PREFIX, concurrency: 1, ...IDLE_CHEAP }
    )
  )
  for (const w of workers) w.on('failed', (job, err) => console.error(`[jobs] ${job?.queueName}/${job?.name} failed:`, err.message))

  const queue = getCronQueue()
  for (const [name, def] of active()) {
    await queue.upsertJobScheduler(name, { pattern: def.pattern, tz: 'UTC' }, { name, opts: { removeOnComplete: 50, removeOnFail: 50 } })
  }
  // Drop schedulers for jobs that no longer exist
  for (const s of await queue.getJobSchedulers()) if (!active().some(([n]) => n === s.key)) await queue.removeJobScheduler(s.key)
  console.log(`✓ Jobs         : workers started, ${active().length} cron schedules registered`)
}

export async function stopJobs() {
  await Promise.all(workers.map((w) => w.close()))
}
