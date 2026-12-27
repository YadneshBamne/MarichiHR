---
title: The test company (sandbox)
description: A permanent practice company that developers and testers can use to try the integration API safely, what it contains, how it resets itself every night and why it can never contact anyone.
order: 4
---

**In short.** The sandbox is a normal MarichiHR company, called "MarichiHR Sandbox" (slug `marichihr-sandbox`), filled with made-up people, a paid payroll month and some leave. Developers connect to it to try the [integration API](/integration/rest-api) without risking real data. Every night it is put back exactly as it was saved, so nothing anyone tried lasts. It never sends email, WhatsApp, text messages or phone alerts.

## Purpose

Integration engineers working for a customer (or for a partner system) need somewhere to make real calls: add a person, change a record, post a clock-in, read leave, receive a webhook. Doing that in a live company would create real employees and real notifications. The sandbox gives them a safe copy of the same system, with the same code, the same database and the same API, so what works there works in production.

The API guide (a readable page at `/api/v1/docs` and an OpenAPI file at `/api/v1/docs/openapi.json`) tells readers to create a key in the sandbox first.

## What the sandbox holds

The company is created by a one-off script, `apps/api/scripts/seed-sandbox.js`, which signs up a company through the public API, exactly as a real customer would, and then fills it in:

| What | Details |
|---|---|
| Plan and apps | Enterprise plan, with the payroll, leave and attendance apps installed; attendance starts on 2027-01-01 so no one is marked absent |
| Country and pay | Zambia, currency ZMW, net-pay rounding |
| Structure | three departments: Finance, Operations, Sales |
| People | an owner and eleven made-up staff, with managers, and logins for each (roles: payroll admins, managers, employees) |
| Pay | the starter salary structure, running contracts for nine people, and **one paid payroll month** (November 2026) so that payslips and payroll numbers exist to read |
| Leave | one approved and one pending leave request |
| An API key | a test key named "Sandbox test key" with scopes for employees, org, leave and attendance (read and write) |

Every person is made up and uses an address under `sandbox.marichihr.invalid`. The `.invalid` ending can never receive mail by definition.

## It never contacts anyone

Three independent layers keep the sandbox silent:

1. **Settings forced off.** When the system loads a company's notification settings, a company marked `sandbox` has email, WhatsApp, text and phone alerts forced to *disabled*, whatever is stored. See [Notifications](/architecture/notifications).
2. **Made-up addresses.** The email transport skips any address ending in `.invalid`, `.test`, `.example`, `.localhost` or at `example.com`/`.org`/`.net`, so even a mis-configured sandbox would not email anyone.
3. **A tested rule.** `mongo-sandbox-backup.test.js` asserts that the sandbox's email, WhatsApp and text switches are off.

Outbound webhooks are a different matter: a tester who registers a webhook URL in the sandbox will receive its events, which is exactly what they want to test.

## The nightly reset

A scheduled job, `sandbox-reset`, runs every night at **21:00 UTC** (23:00 in Lusaka). It needs the scheduler to be on (`JOBS_ENABLED=true`; see [Events and jobs](/architecture/events-and-jobs)).

### How it works

The reset relies on a **saved copy** taken earlier (the "snapshot"), stored in the collection `sandbox_baseline`.

**Taking the copy.** `snapshotSandbox` works out which records belong to the company: records that carry its company id, plus records that belong through a person (leave requests, attendance), through a payroll run or through a payslip. It reads every collection, keeps the matching records in chunks of 100, and stores them together with a copy of the company record itself.

**Resetting.** `resetSandbox`, for each sandbox company:

1. loads the saved copy (and fails if there is none),
2. for every collection, **deletes** everything that belongs to the company *now* (including records the testers added, found through the same ownership rule, extended with the ids in the saved copy so people added or removed since are still covered),
3. **re-inserts** the records from the saved copy,
4. puts the company record back,
5. deletes the sessions (refresh tokens) of everyone in the company, so everybody is signed out.

The job's result lists, per company, how many records were removed and restored. The collections it never touches are the saved copy itself, the job timetable (`job_runs`), the company record (replaced separately), refresh tokens and password-reset links.

### The safety rule

A reset is dangerous if it ever hits a real company, so it is guarded twice. A company can be reset only if it is marked `sandbox: true` **and** its slug starts with `marichihr-sandbox`, **and** it has a saved copy. Anything else throws "This company is not a sandbox". The test suite checks that a real company can never be reset.

## How to get a key and try it

There are two routes:

1. **From the operator.** Whoever runs the system sets up the sandbox, and the seed script writes the test key and the made-up logins to a file *outside the repository*. They hand the key to the developer. The key is stored in the saved copy, so **it still works after every reset**.
2. **Sign in and make one.** With a sandbox login that has HR or System admin rights, create an API key under Settings > Automation > API keys, choosing scopes. A key created this way **disappears at the next reset** (it was not in the saved copy), which is fine for a short experiment.

Then call the integration endpoints with `Authorization: Bearer <key>`. The first checks to run are `GET /api/v1/integration/employees` (expect 200), the same without a key (expect 401), and one write such as adding a person. See [REST API](/integration/rest-api) and [Webhooks](/integration/webhooks).

> **Important:** Nothing in the sandbox is private. Treat anything sent to it as visible to the operator, and do not put real personal data into it. It is wiped nightly but is not a place for confidential data.

## Setting it up and re-saving its copy

Both steps are operator tasks run from `apps/api` against the database named in `MONGO_URI` and `MONGODB_DB` (check them first, because the script writes to whatever they point at):

1. **Create it** (once): run the seed script against a running API, with `OUT` set to a file path outside the repository for the logins and key. It stops with an error if `marichihr-sandbox` already exists. It retries calls that fail from a network hiccup.
2. **Save the copy**: `node -r dotenv/config -r ts-node/register/transpile-only scripts/sandbox-snapshot.ts [slug]`. The slug defaults to `marichihr-sandbox`.
3. **Re-save after any change you want to keep**, for example a new made-up person, a changed plan or an extra key. Anything not saved goes at the next reset.

If the reset ever does damage (for example the saved copy was taken at the wrong moment), fix the sandbox by hand and run the snapshot again.

## Limits

- One sandbox, shared by all testers. Two people testing at once can see each other's changes until the night.
- The reset runs once a night; there is no on-demand reset button for testers.
- The saved copy covers data records, not external effects: calls from the sandbox to an outside system (for example a webhook receiver) cannot be undone.
- It is a different company from the production ones in the same database, so it counts toward the same database size and request limits.
