---
title: Monitoring and troubleshooting
description: How to see whether MarichiHR is healthy - health endpoints, logs, the job log, the audit chain check and the delivery log - and a runbook for the problems most likely to happen.
order: 5
---

**In short.** The API exposes three public health endpoints and a status page, keeps a record of every scheduled job in the database, seals its audit log in a tamper-evident chain that can be verified on demand, and records the outcome of every email, WhatsApp and text message. This page shows where to look, then gives a table of symptoms, likely causes and fixes.

## What to watch

### Health endpoints

| Endpoint | Meaning | Use it for |
|---|---|---|
| `GET /health` | The process is up. No database call. A browser gets a human status page (auto-refreshing every 30 seconds); other clients get JSON | The host's restart check (Railway uses it) and a simple "is it up" monitor |
| `GET /health/status` | JSON with, for the API, the database and Redis: state (`up`, `degraded` if slower than 1 second, `down`), response milliseconds, an uptime percentage over the last 90 samples; plus build id, region, uptime, memory, event-loop lag, and which features are configured | Dashboards and a quick look at what the server thinks of itself |
| `GET /health/ready` | Pings the database and Redis now. `200` if both answer, **`503`** if either fails | Uptime monitors and load balancers |

The samples are taken every 2 minutes (`HEALTH_SAMPLE_SECONDS`) and kept **in memory**, so the history resets on every restart. The "features" block shows only whether things are configured, never values: scheduled jobs on or off, event delivery on or off, email transport, storage configured, web push, assistant.

> **Note:** `/health/ready` includes Redis. If Redis is down or over its limit the API still serves requests, but a monitor on `/health/ready` will report a failure. Point a "site is up" check at `/health` and a "dependencies are healthy" check at `/health/ready`, so you can tell the two situations apart.

### Logs

In production the API writes to standard output and the host (Railway) keeps it; there is no per-request access log (request logging is on only in development). What you will see:

- **Start-up lines**: `MongoDB: Connected`, `Events: delivering to handlers, automations and webhooks every 5 s`, `Jobs: database scheduler started, N jobs`, `API running`. A missing `Jobs` line means the scheduler is off.
- **Job lines**: `[cron] <job>: <result>` on success, `[cron] <job> failed: <message>`, and `[cron] <job> could not be checked: ...` when the scheduler itself could not read the timetable.
- **Event lines**: `[events] handler failed: <type> <message>` and `[events] dispatch failed`.
- **Redis**: `Redis unavailable, continuing without it: ...` each time a non-essential Redis use falls back.
- **Errors**: `Unhandled error:` with the stack, from the error middleware. Error responses to users never include the stack.
- **Email**: `[notify:email] skipped made-up address ...` for demo data.

Because production keeps no per-request log, request bodies (which may hold passwords) are not written to the log. A redaction middleware additionally guarantees that no API response ever contains a raw bank account number.

### The job log

Every scheduled job has a row in the `job_runs` collection with `lastSlot` (the last cron slot claimed), `lastRunAt`, `lastResult` (the first 500 characters of the result) and `lastError`. A System admin can read it through `GET /api/v1/system/jobs`, which also shows each job's description, cron pattern, whether it is scheduled on this server and when it runs next. `POST /api/v1/system/jobs/<name>/run` runs one now. The full list of jobs is in [Events and jobs](/architecture/events-and-jobs). A healthy system shows `lastRunAt` within the last day for every daily job and within minutes for the frequent ones.

### The audit chain check

Audit entries are sealed in a hash chain every 10 minutes (job `audit-seal`): each sealed entry includes the hash of the one before, so changing or removing an old entry breaks the chain. `GET /api/v1/audit/verify` (needs the audit permission) re-reads the chain and answers `intact: true` or lists up to 10 problems ("its content was changed after it was written", "entries n to m are missing"), plus how many entries are sealed and how many are still waiting to be sealed. Run it periodically, and after any unusual database access. See [Audit log](/security/audit-log).

### The delivery log

Settings > Notifications shows what was sent in the last 30 days: who, which channel, the status and a plain reason. It is the first place to look when a person says "I never got the email". It is backed by `GET /api/v1/notification-settings/log` (see [Notifications](/architecture/notifications)). The same screen can send a test message to your own address and check mobile numbers.

### Uptime guidance

The older plan in `docs/operations/uptime-and-monitoring.md` sets a target of **99.9% a month** (about 43 minutes of downtime) and lists a checklist: an uptime check every minute on the readiness endpoint from several regions with an alert after two failures; a check on the sign-in page; alerts for 5xx error rate above 2% for 5 minutes, slow responses, database CPU or storage above 80%, and failed jobs; error tracking with personal data scrubbed; and a monthly review. These are the *targets and checklist*; they describe what to put in place, and the repository does not contain the alerting configuration itself. Alerts must be set up in the host and monitoring service.

## When something goes wrong

| Symptom | Likely cause | What to do |
|---|---|---|
| **Emails are not arriving** | The transport is `log` (nothing is really sent), the sender or key is wrong, the address is made-up, the person or company turned the channel or the kind off, or the provider rejected it | Open the delivery log and read the reason for that message. As a System admin call `GET /api/v1/system/email-check` (shows which settings exist and tests the Mandrill or SMTP login without sending). Use the test-message button in Settings > Notifications. Check `EMAIL_TRANSPORT`, `SMTP_FROM`, and the key. Check the Mandrill activity page for rejections |
| **Email "hangs" or times out on the host** | The host **blocks outbound SMTP** (ports like 587). SMTP connections never complete | Switch `EMAIL_TRANSPORT` to `mandrill`, which sends over HTTPS (port 443) with the same key. The SMTP client gives up after 10 to 20 seconds, so other messages are not blocked, but the failed ones are lost |
| **"Redis limit exceeded" or Redis errors in the log** | The Redis plan's request limit is used up, or Redis is down | The API keeps running: Redis is used only for sign-in and sign-up counters, one-time single-sign-on codes and job-run throttling, each wrapped to continue without it. While it is away, **rate limits and sign-in lockouts weaken** (nobody is locked out, nothing is counted) and `/health/ready` returns 503. Restore or upgrade Redis, or point `REDIS_URL` at a new one and restart. Nightly jobs and event delivery do not use Redis |
| **A deploy did not update the live site** | The deployment fork was not synced, the commit touched no watched path so the host did not rebuild, the build failed, or the health check failed so the old version kept running | Check the fork is at the latest commit; look at the host's deployment list and build log; for an API rebuild with no code change, commit a harmless edit under `apps/api/`. Compare the build id on `/health/status` (`version`) with the latest commit. For the web app, a change to `MARICHI_API_URL` needs a rebuild without cache. See [Deployment](/operations/deployment) |
| **Jobs are not running** (no absences marked, no accruals, no backups) | `JOBS_ENABLED` is not `true`; or the job was left out of `JOBS_ONLY`; or the company does not have the app the job needs; or the process restarted before the slot; or the job fails | `/health/status` → features → scheduled jobs. Read `GET /system/jobs` for `lastRunAt` and `lastError`. Check the log for `Jobs: database scheduler started`. Run the job by hand to see its error. Remember the first-sight rule: a newly added job waits for its next slot |
| **Payroll shows warnings or will not finalise** | The run's checks found something: pay that moved more than the company's change limit since last month, missing statutory data or bank details, someone without a contract, a locked period, or a second approver who is the same person as the first | Read the warnings on the run screen and the pre-run checklist; fix the data (contract, bank verification, input) and re-run; a company that blocks finalising on warnings must clear them first. Two **different** Payroll admins must approve; above the sign-off threshold a System admin who is neither must also sign. See [Payroll overview](/payroll/overview) |
| **A user is locked out** | Ten failed sign-ins for the same email and address in 15 minutes give a 429 for 15 minutes (the audit log records `LOGIN_FAILED_REPEATED` at the fifth and `ACCOUNT_LOCKED` at the tenth). Or the account is disabled, archived, or has a temporary password to change | Wait 15 minutes. If the person forgot the password, they use "Forgot password" (a link by email). HR or a System admin can issue a new temporary password on the person's Login & access tab, or re-enable the login. Check the audit log to tell a forgotten password from an attack |
| **Someone lost their MFA device** | The authenticator app is gone | At sign-in they can use one of their **recovery codes**. If they have none, there is no self-service reset: an operator with database access clears the person's two-step settings (`mfaEnabled` false and the stored secret) in the `users` collection, after verifying their identity through another channel. Their next sign-in can set it up again. Record who did it |
| **API answers 501 or "not available on MongoDB"** | A module that has no MongoDB version | Check [Limitations](/reference/limitations) for what is ported |
| **Browser shows CORS errors** | `CLIENT_URL` does not match the web address exactly | Fix `CLIENT_URL` (scheme, host, no trailing slash) and restart |
| **Payslip PDF fails ("PDF engine could not start")** | Chromium is missing or cannot start | The Docker image includes Chromium; check the reason in brackets in the message and the memory of the service |
| **Starts and exits immediately in production** | `BANK_ENCRYPTION_KEY` is not exactly 64 hex characters, or `MONGO_URI` or `REDIS_URL` is missing | Read the first log lines; fix the variable |
| **A company says data is gone or wrong** | A mistaken change, import or deletion | Use the audit log to find who and when; restore the previous night into a scratch database and copy back (see [Backups](/operations/backups)) |
| **Moving the data to another database or host** | Planned migration, not a fault | Take a fresh backup, copy a day off the cluster, restore into the new database with the **same encryption key**, set `MONGO_URI` and `MONGODB_DB`, start the API (it creates missing collections and indexes), then check `/health/ready`, sign in and open a payslip. Reference tables (statutory tax tables, salary rule categories) travel in the backup; for a brand-new empty database they are copied from the Postgres source with `scripts/copy-reference-to-mongo.ts`. Keep the old system running until checked |

## A short daily and weekly routine

- **Daily (two minutes):** open the status page; confirm all three components are green and that the scheduler line says jobs are on.
- **Weekly:** read `GET /system/jobs` for errors; check the delivery log for failed email; run the audit verify; look at failed webhook deliveries in Settings > Automation.
- **Monthly:** copy a day of backup off the cluster; rotate any credential older than 90 days.
- **Quarterly:** a restore test (see [Backups](/operations/backups)).

## Limits

- Health history is in memory and short. There is no built-in external alerting; add it in the host or a monitoring service.
- Log retention is whatever the host provides.
- `lastResult` for a job is truncated to 500 characters.
