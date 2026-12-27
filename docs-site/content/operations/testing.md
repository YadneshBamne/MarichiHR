---
title: Testing and quality checks
description: How MarichiHR is tested - the HTTP test suites by area, small self-checks inside the code, the production builds that gate every push, the CI workflow and the load test - and how to run one suite.
order: 6
---

**In short.** Quality is checked in four layers. **HTTP test suites** drive the running API exactly as the web app does and assert on the answers (110 files). **Self-checks** are tiny assertions placed at the bottom of important source files. **Production builds** of the API and the web app must succeed before any push. A **CI workflow** repeats the builds and the self-checks on GitHub. There is also a **load test** for payroll speed. Be aware of what is and is not automated: the HTTP suites are run by a developer against a local setup, not by CI.

## HTTP test suites

The suites live in `apps/api/tests/http/*.test.js`. Each one is a plain Node script: it signs up or finds a company, calls the API with `fetch`, and uses a small `check(condition, message)` helper to count passes and print failures. The file header says what it proves. There are 110 files; 45 are for the MongoDB API (`mongo-*`), the rest were written for the earlier Postgres API and cover the same product areas. Most suites create their own throw-away company and remove or deactivate it at the end, so they can be repeated.

What the suites prove, by area:

| Area | Suites | What they prove |
|---|---|---|
| **Sign-up and company** | `onboarding`, `usability`, `login-paste`, `google-signup`, `mongo-flow`, `mongo-admin-fixes` | A company is created in one step; apps gate the API (403 `MODULE_DISABLED`); HR-issued logins and forced password change; pasted passwords with stray spaces; the end-to-end flow on MongoDB (sign up, set up, add people, two Payroll admins, run payroll); plan changes by MarichiHR only |
| **Access and security** | `roles`, `pay-access`, `hardening`, `profile360`, `mongo-legal-controls`, `mongo-sso` | What each role can reach; HR never sees pay and two different Payroll admins must approve; event worker, notifications, chatter isolation between companies; bank-detail change alerts and safety controls; single sign-on against a throw-away identity provider |
| **People** | `record`, `requests`, `org-chart`, `masters`, `master-values`, `import`, `data-import`, `mongo-people`, `mongo-pe-employees`, `documents`, `mongo-files-push` | The employee record and form builder, requests, org chart visibility, master lists, bulk import, document upload rules, archive and reinstate, HR Business Partner scope |
| **Leave** | `leave-group`, `leave-credits`, `leave-extras`, `leave-yearend`, `leave-over-balance`, `approvals`, `mongo-leave` | Accrual and lump sums, carry forward, encashment, blackout periods, approval chains, leave beyond balance |
| **Attendance and time** | `attendance-group`, `attendance-policy`, `time-tracker`, `holidays`, `mongo-attendance`, `mongo-ta-core`, `mongo-ta-people`, `mongo-ta-holidays`, `mongo-ta-gaps`, `helpdesk-timesheets` | Clock in and out, shifts and rosters, locked days, night shifts, policies and penalties, optional holidays, timesheets |
| **Devices, location and face** | `mongo-devices`, `mongo-hikvision`, `mongo-geo`, `mongo-face`, `mongo-track-map` | Biometric terminals (simulated), Hikvision events, clock-in proof and GPS tracking, face matching with synthetic data, the map token |
| **Payroll and pay design** | `salary-admin`, `payroll-group`, `payroll-depth`, `signoff-withholding`, `mongo-pay-design`, `mongo-payroll-screen`, `mongo-payroll2`, `mongo-momo`, `mongo-bank-verify-all`, `mongo-gaps`, `comp-review`, `bank-formats`, `accounting`, `gratuity` | Salary structures and rules, runs, off-cycle and corrections, sign-off threshold, contractor withholding, bank file layouts (including ISO 20022), the ERP-agnostic accounting export, net-only rounding and payment methods, gratuity |
| **Tax** | `tax`, `tax-group`, `tax-declarations`, `ke-ng-tax`, `mongo-tax`, `mongo-tax-due` | Calculators against the authorities' worked examples, company table versions, filing dashboard, declarations and certificates, Kenya and Nigeria, due dates |
| **Expenses and exits** | `expenses`, `mongo-expenses`, `mongo-expense-money`, `pre-approval`, `smart-invoice`, `exits`, `mongo-exits`, `incentives`, `incentive-group` | Claims and per diem through approval into payroll, pre-approvals, ZRA Smart Invoice against the DigiTax test business only, exit and full-and-final settlement, incentives |
| **Performance and hiring** | `performance`, `mongo-appraisal`, `mongo-pe-perf`, `recruitment`, `mongo-recruitment`, `mongo-recruit-types`, `mongo-pe-recruit`, `mongo-careers`, `confirmation`, `mongo-alumni`, `opening-reason` | Goals, appraisal cycles with anonymous 360 and calibration, hiring rules, the public careers page including tenant isolation, probation confirmation, the alumni portal |
| **Workplace** | `announcements`, `policies`, `policy-group`, `policy-requests`, `grievances`, `forums`, `forum-group`, `mongo-workplace`, `mongo-workplace2`, `mongo-workplace-fixes`, `mongo-home` | Announcements, policies (critical ones block the app until accepted), grievances (confidential), community, the home dashboard, approvals inbox and tasks |
| **Reports and audit** | `reports`, `report-builder`, `audit`, `mongo-reports-audit` | Who sees which report, numbers match the database, spreadsheet-safe CSV, field-level audit, secret masking |
| **Integration and platform** | `automation`, `mongo-integrations`, `platform-group`, `mongo-connections`, `assistant`, `notices-group` | Automation rules, API keys and scopes, **company isolation of the integration API**, webhooks signed and sent to a documentation-range address so nothing leaves the machine, personal-data export and erasure, accounting and SMS connections, the assistant with a scripted fake model |
| **Notifications** | `notify-prefs`, `mongo-notify` | The three-way decision (company, person, server), kinds, quiet hours, consent, WhatsApp through a pretend Marichi Talks |
| **Operations** | `mongo-sandbox-backup` | The integration guide, the sandbox and its nightly reset, the encrypted backup and its restore |

## How to run one suite

The suites need a running API and a database. From `apps/api`:

```
# MongoDB suites: API address and database in the environment, then the file
API=http://localhost:4200 node -r dotenv/config tests/http/mongo-notify.test.js

# Older suites use API_URL (default http://localhost:4000) and the .env
node -r dotenv/config tests/http/roles.test.js
```

Some take extra settings. Payroll suites use a month far in the future so they do not clash with existing cycles (`CYCLE_MONTH=2030-02`, `FNF_MONTH=2030-01`). A suite that checks outbound calls uses a documentation-range address (`192.0.2.x`) so no request leaves the machine. Suites that must not touch real storage set `STORAGE_PROVIDER=memory` (a provider that exists for tests and is refused in production). A suite prints each failed check and a final count; exit status and the printed line say whether it passed.

Before suites that sign up companies repeatedly, the sign-up counters in Redis (`signup:*` keys) may need clearing, because sign-ups are rate limited.

## Self-checks

Important logic files end with a block like this:

```ts
if (require.main === module) {
  console.assert(entitlements('starter').apps.includes('payroll'), 'starter has payroll')
  console.log('plans.catalog ok')
}
```

It runs only when the file is executed directly, needs no database or network, and is the smallest thing that fails if the logic breaks. Examples: the plan catalogue, the notification decision and quiet-hours maths, WhatsApp template selection, the email template and made-up-address rule, the audit hash chain, the backup's encrypt and decrypt, the scheduler's cron slots, bank file formats, the accounting journal, DigiTax and filing adapters. Run one with `npx ts-node --files <file>` from `apps/api` (or `node -r ts-node/register/transpile-only <file>`).

## The local test rig

The MongoDB suites need: a MongoDB that is a **replica set** (sign-up and several workflows use transactions, which a standalone server refuses), a Redis reachable at `REDIS_URL` (the API will not load without one), a separate database name for development (for example `marichihr_dev`, so tests never touch production), and the API started from the compiled build or with `npm run dev:mongo`. Local dev servers are described in `.claude/launch.json` (API on 4000, web on 5173, further instances on other ports so a test API can run beside the main one).

> **Note:** The repository does not contain a script that builds the local MongoDB replica set or a Redis stand-in; they are set up by the developer. On the MongoDB path the API uses Redis only for simple counters and short-lived codes, so a lightweight Redis-compatible server is enough in principle, but this has not been written down as a supported setup. Keep test runs light, because a hosted Redis has a request limit and a hosted database has size limits.

## Production builds before every push

The web host builds with a stricter TypeScript setting than `tsc --noEmit` (unused variables and implicit `any` fail the build), and the API host builds with the compiler too. So the real builds are run, not just a type check:

- `npm run build -w web`
- `npm run build -w @marichihr/api`

A local `.git/hooks/pre-push` script runs both and **refuses the push** if either fails. Hooks are not stored in the repository, so each developer machine has its own copy; the CI workflow below is the shared safety net.

## The CI workflow

`.github/workflows/deploy-gcp.yml` runs on every push to `main`, every pull request and by hand. Its `test` job:

1. installs dependencies with `npm ci`,
2. generates the Prisma client and checks that the two copies of the schema (`packages/database` and `apps/api`) are identical,
3. builds the API and the web app,
4. runs five database-free **self-checks**: bank formats, accounting export, DigiTax adapter, filing adapters and WhatsApp templates.

For pull requests it also builds both Docker images and checks that Chromium starts inside the API image. The deploy job only runs once Google Cloud is configured (see [Deployment](/operations/deployment)).

> **Important:** CI does **not** run the HTTP suites, because they need a live API and database. A change is verified by the developer running the relevant suites before pushing. The self-checks listed above are the only tests CI runs.

## The load test

`apps/api/tests/load/load-test.js` creates a throw-away company with N people (bulk-seeded with running contracts), then times a full payroll run through the API and reports the cost per person and an estimate for 5,000 people. It then runs C concurrent users reading the dashboard for S seconds and reports requests per second and the 50th and 95th percentile response times (`N=300 C=20 S=30 node -r dotenv/config tests/load/load-test.js`). The script was written for the Postgres code path and uses that path's database client, so on its own it does not measure the MongoDB system. Latency numbers also depend heavily on the distance between the API and the database; measure on the production arrangement, not across continents.

## Limits

- No automated browser (end-to-end UI) tests; the web app is checked by building it and by manual use.
- HTTP suites are manual, not part of CI.
- Several suites for the older Postgres API remain for the shared product areas, but only the MongoDB API is the production system.
