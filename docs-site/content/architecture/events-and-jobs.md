---
title: Events and scheduled jobs
description: How MarichiHR records and delivers domain events, how its database-backed scheduler runs nightly and hourly jobs, a table of every job, and how to run one by hand.
order: 8
---

**In short.** Two background mechanisms keep the product moving without a person clicking. **Domain events** are small records ("a leave request was approved", "payroll was paid") that the system writes when something important happens and later delivers to notifications, company automation rules and signed webhooks. **Scheduled jobs** are timed tasks (mark absences, accrue leave, send reminders, back up the database). On the production MongoDB API both run inside the API process and keep their state in the database, so they need no queue server.

## Domain events

### Recording

When something worth reacting to happens, the module that did the work writes a row in the `domain_events` collection with a company id (`tenantId`), an event type such as `leave.request.approved`, a payload (ids and a few facts, never a copy of the record) and the status `pending`. The write happens next to the business change, so an event is never lost because a later step failed. Events written by the older hand-made Mongo services carry a field `type`; those written through the Prisma-compatible layer carry `eventType`. The pump reads both.

### Delivering: the event pump

`infrastructure/events/pump.mongo.ts` starts with the API (unless `EVENT_PUMP=false`) and runs three timers:

| Timer | What it does |
|---|---|
| every 5 seconds | delivers up to 50 pending events |
| every 60 seconds | retries failed webhook deliveries |
| every hour | deletes delivered events older than 30 days |

Delivering one event goes in these steps:

1. **Claim.** The pump atomically flips one event from `pending` to `processing` (`findOneAndUpdate`, oldest first). Because the claim is atomic, two API servers can run at once and never send the same event twice.
2. **Handlers.** Built-in handlers for that event type run one after another. Examples: `employee.created` credits leave to the new person; `policy.published` notifies the audience and posts company-wide policies to the News space; `leave.request.submitted`, `.approved`, `.rejected` and `leave.approval.escalated` notify the right people; `payroll.cycle.disbursed` tells Payroll and System admins, posts a "payroll paid" item and, if enabled, pushes the accounting journal; `attendance.locked`, `attendance.absent.marked`, `contract.expiring.soon`, `contract.expired`, `exit.initiated`, `announcement.published` and `grievance.raised` have their own. A handler that throws is logged and does not stop the event.
3. **Automations.** The company's automation rules are evaluated (see [Automation](/integration/automation)).
4. **Webhooks.** A signed delivery is queued for every webhook endpoint subscribed to the event type (see [Webhooks](/integration/webhooks)).
5. **Done.** The event becomes `delivered` with a timestamp. If something outside the handlers throws, it becomes `failed` and its `retryCount` goes up.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> processing: pump claims it
    processing --> delivered: handlers, automations and webhooks done
    processing --> failed: unexpected error
    processing --> pending: stuck over 5 minutes
    failed --> pending: events-sweep, under 10 tries
    delivered --> [*]: deleted after 30 days
```

### Idempotency: why a retry is safe

Retries are normal, so everything downstream must tolerate seeing the same event twice. Three rules make that true:

- **Notifications are de-duplicated.** A notification row is unique per event id, person and type, so a re-delivered event never notifies the same person twice.
- **Handlers are written to be idempotent**, for example leave crediting records what it has already credited.
- **Webhook deliveries carry an `Idempotency-Key`** so the receiving system can ignore a repeat.

A pump that died halfway leaves an event in `processing`. Events stuck there for more than 5 minutes are put back to `pending` on the next tick. The `events-sweep` job (below) also puts `failed` events with fewer than 10 tries back to `pending`.

> **Note:** The event pump does not use Redis or a queue. On the older Postgres API, events went through a BullMQ queue; on MongoDB there is no queue, just the database and the pump.

## Scheduled jobs

### The scheduler

Jobs are defined once, in `infrastructure/jobs/jobs.ts`: a name, a cron pattern (always **UTC**), a description and a function. On the MongoDB API the scheduler in `mongo-scheduler.ts` keeps its timetable in the database collection **`job_runs`**, not in Redis, so a Redis problem can never stop the nightly jobs.

Every 30 seconds each server does this for each job:

1. Work out the **latest slot** of the cron pattern that has already passed.
2. Try to **claim** it: an atomic update that sets `lastSlot` to that slot only if the stored `lastSlot` is older. Exactly one server wins, so several API servers never run the same slot twice.
3. The winner runs the job **for every active company**, one job after another (a single chain, so heavy jobs never overlap). The result or the error is written back to the `job_runs` row (`lastRunAt`, `lastResult`, `lastError`).

Two details are worth knowing:

- **First-sight rule.** The first time a job name is seen, the scheduler only records its current slot and does not run it. This means switching the scheduler on, or adding a new job, never fires everything at once. The job first runs at its next real slot.
- **Only the latest slot is caught up.** If the server was down for several slots of one job, it runs the job once when it comes back, not once per missed slot. That is safe because every job is idempotent and looks at data, not at "how many times was I called".

### Switching it on, and which jobs run

On MongoDB the scheduler is **opt-in**: it starts only when `JOBS_ENABLED=true` (the default is `false`). When it starts, it registers the jobs named in `JOBS_ONLY`. `mongo-mode.ts` sets a fixed default list for `JOBS_ONLY` if the variable is not set: every job in the table below **except `webhook-retry`**, because the event pump already retries webhooks every minute. Setting `JOBS_ONLY` yourself replaces the default list completely, so a job you leave out stops running. This default list is a hard-coded string, so a *new* job must also be added to it, or it will exist in the code but never be scheduled.

> **Important:** With `JOBS_ENABLED` unset, none of the nightly jobs run: no backup, no audit sealing, no absence marking. The health page reports this as the feature "Scheduled jobs". See [Monitoring](/operations/monitoring).

### Every job

Times are UTC. "Hourly at :15" means 00:15, 01:15 and so on. Lusaka is UTC+2 and India UTC+5:30.

| Job | When (UTC) | What it does |
|---|---|---|
| `events-sweep` | every 10 min | Puts failed events (fewer than 10 tries) back in the pump's queue; publishes announcements scheduled for now |
| `webhook-retry` | every 5 min | Retries failed webhook deliveries (up to 6 attempts). Not in the default list on MongoDB; the pump does this |
| `people-dates` | 04:30 | Birthdays, work anniversaries and probation endings, for automation rules and webhooks that listen to them |
| `leave-sla-escalation` | hourly at :15 | Escalates leave approvals past their deadline (leave app) |
| `absent-marking` | 00:30 | Marks working days with no attendance or approved leave as absent, for the last 3 business days; skips holidays, locked periods and days before the attendance start date (attendance app) |
| `contracts` | 01:00 | Activates contracts on their start date, expires them after their end date, alerts 30 days before expiry |
| `position-changes` | 01:10 | Applies future-dated department, manager, position and location changes whose day has come |
| `leave-year-end` | 01:30 | On the first day of the leave year: carry forward, encash or lapse leave left from the year that ended, once (leave app) |
| `carry-forward-expiry` | 01:45 | Lapses carried-forward leave not used within its expiry window (leave app) |
| `leave-accrual` | 02:00 | Monthly leave accrual (once per person, type and month) and yearly lump sums (once per leave year, pro-rated for joiners) (leave app) |
| `leave-attendance-check` | 02:15 | Approved leave on a day the person clocked in becomes a task for their manager (last 7 days) (leave app) |
| `absence-flags` | 02:45 | Tells HR when someone's unapproved absences this month reach the attendance policy threshold, once a month per person (attendance app) |
| `geomark-purge` | 03:20 | Deletes clock-in proof photos older than each company's retention period |
| `tracking-purge` | 03:40 | Deletes GPS points older than the retention period and closes sessions left open |
| `grievance-retention` | 03:40 | Deletes grievance cases closed longer ago than the company keeps them (7 years unless a System admin changed it), with messages and files |
| `declaration-window` | 05:00 | Tax declaration window: announces opening, reminds those who have not submitted 3 days before closing (payroll app) |
| `goal-reminders` | 05:00 | Goal deadline within 3 days or passed, goal waiting 3 days for acceptance, agreed goal whose cycle ended without a review; one reminder a day |
| `request-reminders` | 05:15 | Profile requests: a reminder the day before the due date, weekly while overdue |
| `appraisal-reminders` | 05:15 | A peer who has not answered a 360 request after 3 days gets one reminder |
| `probation-reminders` | 05:30 | HR and the manager are told 30 and 7 days before probation ends, once each |
| `policy-exception-expiry` | 05:50 | Flags an approved policy exception a week before it ends, marks it expired when it has |
| `document-expiry` | 06:00 | Reminds the person and HR 30 days, 7 days and on the day a document or ID expires |
| `statutory-due` | 06:30 | Reminds Payroll and Compliance 3 days before, on the day, and weekly when late, until each monthly return is recorded as filed |
| `helpdesk-maintenance` | hourly at :10 | Closes tickets resolved for 7 days; flags a ticket past its response target once and tells HR |
| `exit-last-day` | hourly at :25 | After the last working day the leaver's sign-in ends and later leave is cancelled; reminds the owner of a clearance open over 3 days (exits app) |
| `tracking-watch` | every 5 min | Tells the manager (HR if none) when a tracked person has stopped reporting, once per silence |
| `audit-seal` | every 10 min | Seals new audit entries into a hash chain and removes entries older than 7 years (see [Audit log](/security/audit-log)) |
| `notify-held` | every 10 min | Sends WhatsApp and phone alerts that were held for quiet hours, once the hours end |
| `sandbox-reset` | 21:00 | Puts the test company back to its saved copy (see [Sandbox](/operations/sandbox)) |
| `backup-nightly` | 22:30 | Encrypted copy of the whole database, newest 14 days kept (see [Backups](/operations/backups)) |

That is 30 jobs in the code; 29 are scheduled by default on MongoDB.

Jobs marked with an app only run for companies that have that app installed (the scheduler asks which companies have it). `backup-nightly` and `sandbox-reset` are global: they ignore the company argument.

## Running a job by hand

A System admin (permission `system:configure`) can use two endpoints:

- `GET /api/v1/system/jobs` lists every job with its description, cron pattern, whether it is scheduled on this server, when it last ran, its last error (if any), and when it runs next.
- `POST /api/v1/system/jobs/<name>/run` runs one job immediately, inside the request, and returns its result. For per-company jobs it runs for the **caller's company only**. It is limited to 6 runs a minute per company and job, and answers `404` for an unknown name.

Because jobs are idempotent, running one by hand is safe: it will do only what is still due.

## Limits

- The scheduler runs in the API process. A very heavy job slows the same process that serves requests; the chain runs one job at a time to limit that. A separate worker process is only available on the Postgres code path.
- Cron times are UTC and not adjusted per company time zone; jobs that care about local days (absence marking, exit day) compute the company's local date inside the job. `exit-last-day` runs hourly for that reason.
- A job that fails is logged and its error is stored in `job_runs`, but nothing alerts anyone automatically. Watch the logs and the job list (see [Monitoring](/operations/monitoring)).
