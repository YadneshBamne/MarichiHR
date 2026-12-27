---
title: Multi-tenancy
description: How many companies share one MarichiHR system, what is created when a company signs up, how their data is kept apart, and where the limits of that separation lie.
order: 6
---

**In short.** MarichiHR is multi-tenant: many companies ("tenants") use the same running system and the same database, and each one only ever sees its own data. A company is one record in the `tenants` collection, and almost everything else in the database carries that company's id. The separation is *logical*: it is enforced by the application code and checked by tests, not by a separate database per company. This page explains the model, how it is enforced, and what that does and does not guarantee.

## The tenant model

A **tenant** is one customer company. In the code and the API the words *tenant* and *company* mean the same thing. Each tenant has:

- an `id` (a random UUID) and a **slug**, a short unique name such as `acme-ltd`. The slug is the company's "workspace address". It is unique across the whole system and is generated from the company name when the company signs up (a short random suffix is added if the name is taken).
- its own **users**, **employees**, roles, org units, leave types, payroll data, policies and so on. Each of these records stores a `tenantId` field that points back to the tenant.
- a list of installed **apps** and a **plan** (see [Plans and apps](/architecture/plans-and-apps)).

A person's login belongs to exactly one tenant. The same email address *can* exist in two companies (there is a unique index on tenant plus email, not on email alone). In that case the sign-in screen asks for the organisation after the email is entered, and the API answers `ORG_REQUIRED` until it is given.

```mermaid
erDiagram
    TENANT ||--o{ USER : has
    TENANT ||--o{ EMPLOYEE : has
    TENANT ||--o{ ROLE : defines
    TENANT ||--o{ PAYROLL_CYCLE : runs
    USER ||--o| EMPLOYEE : "may be linked to"
    EMPLOYEE ||--o{ PAYSLIP : receives
```

## What happens when a company signs up

Anyone can create a company at `/signup`. The request is `POST /api/v1/auth/signup` with the company name, the owner's name, email and password. The server creates the whole starting workspace in a single **database transaction**, so a company is either fully created or not created at all. A half-built company cannot exist.

> **Note:** On the older Postgres version of the API the same step is one SQL statement. On the production MongoDB API it is one MongoDB transaction (`session.withTransaction`), which is why the production database must be a replica set (MongoDB Atlas is).

Inside that transaction the server writes:

| What | Details |
|---|---|
| The tenant | name, slug, default plan (Growth), the apps that plan includes, employee code prefix `EMP` with 4 digits, active flag |
| Roles | the standard system roles for this company (employee, manager, hr_admin, payroll_admin, compliance_officer, system_admin, and so on) |
| Leave types | the default leave types, each with default rules |
| Activity types, expense categories, payroll input types | the default lists a new company starts with |
| A shift | "Standard 9-6" |
| A working calendar | "Standard 40h Mon-Fri" |
| A root org unit | named after the company |
| The owner | a user and an employee record (code `EMP0001`) holding the roles employee, hr_admin and system_admin |
| Leave balances | one zero balance per leave type for the owner |

The owner then goes through `/onboarding`: choose apps, fill in the company profile and logo, add the first people. Until that is finished, administrators of the company are sent to the setup screens and everyone else sees a "being set up" message. The sign-up call is rate limited to 10 new companies per network address and 3 per email address in an hour (the counters live in Redis).

## How isolation is enforced

There is no single switch that makes a system multi-tenant. It is a discipline applied at every layer, and MarichiHR uses four overlapping ones.

### 1. The tenant comes from the token, never from the request

When someone signs in, the server issues a signed access token (a JWT) that contains the user id, the **tenant id**, the employee id and the user's role names. Every protected route first runs the `authenticate` middleware, which verifies the token and puts these values on `req.user`. Code reads `req.user.tenantId`. It never accepts a tenant id from the URL, the query string or the body, so a caller cannot ask for another company's data by changing a parameter.

### 2. Every query is scoped by `tenantId`

Every read and write of company data includes the tenant in its filter, for example `{ _id: id, tenantId }`. A record is *loaded tenant-scoped first*, and only then changed. The code never does a blind `update({ where: { id } })` on an id supplied by the caller.

### 3. Denied reads look like "not found"

If a record exists but belongs to another company (or to a person the caller may not see), the API answers **404 Not Found**, not 403. That way an outsider cannot even learn that a given id exists. 403 is used when the caller is in the right company but lacks the permission.

### 4. Shared access helpers

Rules that are easy to get wrong are written once in `shared/utils/access` and reused: who may see a profile, who may see compensation (only the person, Payroll admins and Compliance officers, never HR), who may approve a request (the direct manager or HR, never yourself), and the HR Business Partner scope (an HR admin restricted to certain departments). See [Roles and permissions](/security/roles-and-permissions).

Other layers add to this: request bodies are validated with strict schemas that reject unknown fields, so a caller cannot slip a `tenantId` into a body; records written by background jobs carry the tenant id of the company the job is running for; and outbound calls to company-supplied URLs go through a public-address check. See [Security overview](/security/overview).

### Tests that prove it

Isolation is covered by HTTP test suites that run against a live API. Examples: `hardening.test.js` creates an inactive second company and proves that a record list never shows another tenant's rows on the same entity id; `mongo-integrations.test.js` proves that an API key of one company cannot read another company's data; `mongo-careers.test.js` proves tenant isolation of the public careers pages (a job opening of company A is invisible through company B's address); `roles.test.js` and `pay-access.test.js` cover role limits inside a company. See [Testing](/operations/testing) for the full list.

## Per-company settings

Because each company is a record, many behaviours are settings on that record rather than global switches. The main ones:

| Setting | What it controls |
|---|---|
| Company profile | legal name, industry, country, base currency, time zone, logo, address, P.O. box, phones, email, website. Address and contacts are printed on payslips. Country and currency lock once the company has contracts or payroll runs |
| Employee code format | prefix and number of digits for codes like `EMP0007` |
| Installed apps and plan | which modules exist at all (see [Plans and apps](/architecture/plans-and-apps)) |
| Hidden menu pages | `hiddenNav`: a company can hide pages such as Community or Grievances from its menu (the dashboard and settings can never be hidden) |
| Attendance start date | `attendanceStartsOn`: the nightly absent-marking skips every day before it, so turning Attendance on does not mark everyone absent and cut pay |
| Payroll preferences | one or two approvers for a run, a sign-off threshold above which a System admin must also sign, the pay-change alert percentage, whether the run is blocked on warnings |
| Rounding | `payrollRounding`: keep cents, round every payslip amount to a whole unit, or round only the net pay |
| Notifications | which of email, WhatsApp, text and phone alerts the company uses, per kind of message, plus quiet hours (see [Notifications](/architecture/notifications)) |
| Sign-in rules | require two-step sign-in for admins; single sign-on with the company's own identity provider |
| Policies | leave policies, attendance policies, approval chains, expense limits, bank file layouts and tax-table versions are all stored per company |
| Retention | for example how long clock-in photos, tracking points and closed grievances are kept |

Changing these settings is restricted to HR or System admins, and each change writes an audit entry (for example `COMPANY_UPDATED`, `APPS_CHANGED`, `PLAN_CHANGED`).

## The test company

One special tenant, `marichihr-sandbox`, exists for developers to try the integration API. It is flagged `sandbox: true`, holds made-up people, resets itself every night and never sends email, WhatsApp, text or push messages. It is the same code and the same database as real companies, just a company with a flag. See [Sandbox](/operations/sandbox).

## Limits of logical isolation

It is worth being plain about what this design is and is not.

- **One database, shared collections.** All companies' records live in the same MongoDB collections, separated by the `tenantId` field. A bug in a query that forgot the tenant filter would be a cross-company leak. The defences are the code conventions above, review, and the test suites. There is no database-level rule that automatically adds the filter.
- **Leave and attendance records belong through the person.** Some collections (for example leave requests) do not carry `tenantId` themselves; they belong to a company through their `employeeId`. Access to them is therefore checked through the employee. This matters for backups too (see [Backups](/operations/backups)).
- **Shared infrastructure.** The API process, Redis and the backup database are shared. Noisy-neighbour effects are possible (one company running a large payroll uses the same server).
- **One encryption key per deployment.** Sensitive fields (bank numbers, ID numbers, MFA secrets) are encrypted with one key for the whole system, not one per company. See [Data protection](/security/data-protection).
- **In-memory caches.** Plan, app and HR-scope lookups are cached for up to a minute per process, so a change can take up to a minute to apply everywhere.

### What stronger isolation would need

If a customer needs more than logical separation, the options in increasing strength are: a separate **database** per company on the same cluster (the connection is already a setting, `MONGODB_DB`, but the code opens one database per process, so this means a process per company); a separate **deployment** (API, database, Redis) per company, which the container image and the environment-variable configuration already allow; and per-company **encryption keys**, which would need a change to the key handling. None of these is built as a product feature today. See [Limitations](/reference/limitations) and [Deployment](/operations/deployment).
