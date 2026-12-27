---
title: Repository layout
description: A folder-by-folder tour of the MarichiHR monorepo and the conventions every new module follows.
order: 3
---

**In short.** The whole product lives in one Git repository managed with npm workspaces. There are three packages: the API, the web app and the shared database package. Inside the API, code is grouped by business area, and every area follows the same shape (router, schema, controller, service) and the same rules (company-scoped queries, strict validation, central access checks). Learning one module teaches you all of them.

## The monorepo at a glance

```text
marichiHR/
  package.json            workspaces: apps/* and packages/*
  apps/
    api/                  the API (Node.js, Express, TypeScript)
    web/                  the web app (React, Vite, TypeScript)
  packages/
    database/             the Prisma schema, migrations and seed scripts
  deploy/                 hosting configuration (Railway, Google Cloud, HTTP forwarder)
  docs/                   operation and integration notes written for people
  docs-site/content/      the source of this documentation website
  .github/workflows/      continuous integration (and a prepared Cloud Run deploy)
  railway.mongo.json      Railway build and start settings for the MongoDB API
```

**npm workspaces** means one `npm install` at the root installs all three packages into one `node_modules` and one `package-lock.json`. Only npm is used.

## apps/api

The API's source is `apps/api/src`. Its top level:

| File or folder | Purpose |
|---|---|
| `server.mongo.ts` | The production entry point. Loads `mongo-mode.ts` first, connects to MongoDB, creates indexes, starts the HTTP server, the event pump and (when enabled) the job scheduler. Refuses to start in production without a valid 64-hex-character `BANK_ENCRYPTION_KEY`. |
| `server.ts`, `worker.ts` | The PostgreSQL flavour's entry points (HTTP server, and a separate worker for queues and jobs). Not used in production. |
| `app.ts` | Builds the Express app: security middleware, then every router mounted under `/api/v1`. |
| `mongo-mode.ts` | Swaps modules for MongoDB versions at load time ([Two database modes](/architecture/two-database-modes)). |
| `mongo-extras.router.ts` | A few small routes that sit inline in the Postgres routers (pay groups, legal entities), re-implemented for MongoDB. |

### modules/

One folder per business area. At the time of writing these are: `accounting`, `activities` (tasks), `alumni`, `announcements`, `approvals`, `assistant`, `attendance`, `audit`, `auth`, `automation`, `backup`, `company`, `connections`, `dashboard`, `devices`, `employees`, `exits`, `expenses`, `forums`, `geomark`, `grievances`, `helpdesk`, `holidays`, `incentives`, `leave`, `masters`, `notifications`, `payroll`, `performance`, `policies`, `policy`, `privacy`, `recruitment`, `reports`, `salary`, `sandbox`, `tax`, `timesheets` and `tracking`.

Inside a module you will find some of these files:

| Pattern | Meaning |
|---|---|
| `x.router.ts` | URLs, permissions and validation for each route. |
| `x.schema.ts` | zod schemas for request bodies, queries and parameters. |
| `x.controller.ts` | Turns an HTTP request into a service call and the result into JSON. |
| `x.service.ts` | The business rules. The only layer that decides what is allowed. |
| `x.repository.ts` | Database reads and writes (in some modules). |
| `x.mongo.ts`, `x.service.mongo.ts` | The MongoDB version of a Postgres file, with the same exported names. |
| `x.mongo.router.ts` | A router that exists only on MongoDB (helpdesk, timesheets, alumni, devices, and others). |
| `x.shim.ts` | A small adapter that wraps the original file (for example the notification sender, whose role lookup differs on MongoDB). |
| `x.check.ts` or an inline `if (require.main === module)` block | A runnable self-check. |

### middleware/

| File | What it does |
|---|---|
| `auth.middleware.ts` | Verifies the bearer token and enforces the "first do this" states (new password, two-step setup, critical policy, alumni-only, revoked access). |
| `rbac.middleware.ts` | `requirePermission('area:action')` and `requireRoles(...)`; the role-to-permission table lives here. |
| `module.middleware(.mongo).ts` | `requireModule(app)` and `requireFeature(feature)` for installed apps and plan features. |
| `validate.middleware.ts` | Runs a zod schema over `{ body, query, params }` and replaces `req.body` with the parsed result. |
| `error.middleware.ts` | The single place errors become JSON. |
| `redact.middleware.ts` | Removes bank account numbers from every response. |
| `tenant.middleware.ts` | A thin alias of `authenticate`. |

### infrastructure/

| Folder | Contents |
|---|---|
| `database/` | The Prisma client (Postgres), the Prisma-compatible client for MongoDB (`prisma.mongo.ts`), the stub that selects it, and a bulk-insert helper. |
| `mongo/` | `mongo.ts`: connection, the Mongoose models of the core collections and start-up index creation. |
| `events/` | `eventBus.ts` (record an event), `handlers.ts` (what happens for each event type) and `pump.mongo.ts` (delivery). |
| `jobs/` | `jobs.ts` (the list of scheduled jobs) and `mongo-scheduler.ts` (the database-backed timetable). |
| `notifications/` | `notify.ts` (in-app rows and email, WhatsApp, SMS and push transports), preferences, held messages, WhatsApp template mapping. |
| `storage/` | One storage interface with S3-compatible, Cloudinary and (tests only) in-memory providers. |
| `cache/` | The Redis client and `soft()`, which lets a Redis problem fail open. |
| `auth/` | Immediate access revocation (`revoke.ts`). |
| `health/` | `/health`, `/health/status` and `/health/ready`. |

### integrations/ and shared/utils/

`integrations/` holds adapters to outside systems: `digitax.ts` (ZRA Smart Invoice), `filing/` (statutory filing adapters), `erp/` (QuickBooks, Xero, Zoho, Sage), `sms/` (Africa's Talking, Twilio) and `connections/` (storing company connections and pushing to an accounting system).

`shared/utils/` holds the small tools every module uses: `AppError`, `asyncHandler`, the access rules (`access.ts` and `access.mongo.ts`), date-only helpers (`businessDate.ts`), field encryption (`crypto.ts`), CSV, pagination, a short cache and the audit-on-sign-in helpers.

### scripts/ and tests/

`scripts/` has operational tools: `backup-now.ts`, `backup-download.ts`, `restore-backup.ts`, `copy-reference-to-mongo.ts` (copies shared reference tables), `seed-sandbox.js`, `sandbox-snapshot.ts`, `set-plan.ts`, `storage-check.ts` and `ensure-chrome.js`. `tests/http/` holds 110 flow tests; `tests/load/` holds a load test. See [Testing](/operations/testing).

## apps/web

The web source is `apps/web/src`:

| Folder | Contents |
|---|---|
| `main.tsx`, `App.tsx` | Start-up, providers and the full route table with role and app guards. |
| `pages/` | One folder per area: `attendance`, `employees`, `leave`, `payroll`, `expenses`, `exits`, `approvals`, `performance`, `reports`, `salary`, `settings`, `workplace`, `public` (landing, sign-up, careers, password reset), `onboarding`, `system` (404, 403, error pages). |
| `components/` | The shell (`AppShell`), command palette, notification bell, product tour, assistant panel, and `ui/` building blocks (Modal, Popover, Toast, Avatar, Icon, PageHeader and others). |
| `lib/` | `api.ts` (HTTP client), `nav.ts` (the product map), `queryClient.ts`, `i18n.ts` and `i18n/` dictionaries, `motion.ts`, `format.ts`, `apps.ts`, and `hooks/` (one data hook file per area). |
| `contexts/` | `AuthContext` (signed-in person, roles, tenant). |
| `styles/theme.css` | Every colour, radius, shadow and reusable class. |
| `public/` | The static landing page, the PWA manifest and service worker, icons, and the face-model files. |

How these pieces behave is explained in [Frontend](/architecture/frontend).

## packages/database

The Prisma schema (`prisma/schema.prisma`, 137 models), 59 migration folders for the PostgreSQL flavour, and seed scripts (`seed.ts`, `seed-salary.ts`, `seed-payroll.ts`, `seed-expenses.ts`). The API keeps its own copy of the schema under `apps/api/prisma`, and CI checks that the two copies are identical. On MongoDB there are no migrations: collections and indexes are created at start-up from code ([Data model](/architecture/data-model)).

## deploy, docs and .github

- `deploy/railway/` and `railway.mongo.json`: Railway settings for the MongoDB API. `deploy/gcp/`: plain settings and the list of secret names for the prepared Cloud Run deploy. `deploy/http-forwarder/`: the one-file plain-HTTP forwarder for biometric terminals.
- `docs/`: hand-written notes on deployment, integrations (accounting export, bank formats, DigiTax) and operations (backup and restore, uptime and monitoring).
- `.github/workflows/deploy-gcp.yml`: CI for every push, plus a deploy job that waits for Google Cloud to be configured.

## Conventions every new module follows

1. **Router, schema, controller, service.** The router lists each URL with its permission and validator; the service decides. Keep controllers thin.
2. **Every query is scoped by `tenantId`.** Load the record by id *and* company; if it is not there, answer `404`. Never update by id alone.
3. **Strict request bodies.** Use `zod` `.strict()` or an explicit whitelist, and never spread `req.body` into a database call. A field the schema does not know is refused or stripped.
4. **Use the access helpers.** `assertProfileAccess`, `assertCompensationAccess`, `assertCanApprove` and `hrScope` in `shared/utils/access` decide who may see or approve what. Do not re-derive these rules in a service.
5. **Date-only values are UTC midnight.** Dates such as a birthday or a leave day are stored from `YYYY-MM-DD` as midnight UTC, using the helpers in `businessDate.ts`, so a time zone can never shift them by a day.
6. **Archive, do not delete.** Use an `active` flag.
7. **Cross-module effects go through events.** Record a domain event; handlers in `infrastructure/events/handlers.ts` must be idempotent. User-facing alerts go through `notify()`.
8. **Scheduled work goes in `jobs.ts`.** Cron expressions are in UTC, jobs run per company and must be safe to run twice.
9. **Outbound calls to company-supplied addresses** (webhooks, accounting push) must pass a public-address check (https and a public IP only) and be signed.
10. **Leave a check behind.** Non-trivial logic gets a small runnable self-check; user-facing flows get an HTTP flow test.

## How a request is validated and authorised

A typical route reads like this (simplified from the leave module):

```ts
leaveRouter.use(authenticate)
leaveRouter.post(
  '/requests',
  requirePermission('leave:write'),
  validate(ApplyLeaveSchema),
  leaveController.applyLeave,
)
```

- `authenticate` proves *who* is calling and which company they belong to (both come from the signed token, never from the request body).
- `requirePermission('leave:write')` proves their role may perform this kind of action at all.
- `validate(ApplyLeaveSchema)` proves the input has the expected shape and ranges.
- The service then asks the *finer* questions the route cannot: is this person allowed to act on *this* employee (own record, reporting line, HR scope)? Is the date inside a locked period? Is the balance sufficient, or should the approver choose paid or unpaid?

Mounting adds one more layer: `app.ts` wraps whole routers with `requireModule` and `requireFeature`, so a route of an uninstalled app or a plan-gated feature never reaches the module's own checks. The order is always the same: sign-in, then app and plan, then permission, then shape, then business rule.

> **Important:** Because every layer fails closed, a new route that forgets `requirePermission` is the most likely mistake in review. The flow tests (for example the roles and hardening suites) exist to catch it.
