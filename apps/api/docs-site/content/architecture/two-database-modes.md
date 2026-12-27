---
title: Two database modes
description: Why the API has a PostgreSQL flavour and a MongoDB flavour, how modules are swapped at load time, and the rules for adding a module.
order: 4
---

**In short.** MarichiHR was first built on PostgreSQL with Prisma. Production now runs on MongoDB. Instead of rewriting every route, the project keeps one set of routers, validators and permission checks, and swaps the data-touching code for MongoDB versions when the server starts. The result is that the live system is the MongoDB flavour, the PostgreSQL flavour still exists in the same repository, and anything not yet ported answers a clear `501` instead of failing silently.

## Why two flavours exist

The product was built prompt by prompt on PostgreSQL (hosted on Neon) with Prisma as the data library: 137 models and 59 migrations. A later decision moved the data layer to MongoDB Atlas and the host to Railway. Rewriting hundreds of routes, validators and role checks would have been slow and risky, because those parts have nothing to do with the database. So the move was done in layers:

1. The routes, zod schemas, permission checks and business modules stay exactly as they are.
2. Where code talks to the database, a MongoDB version with the **same exported names and the same response shapes** is written next to the original.
3. At start-up, the MongoDB versions are slipped in place of the originals.

Both flavours live in the same repository and share the same HTTP contract. The web app does not know which one it is talking to.

| | PostgreSQL flavour | MongoDB flavour (production) |
|---|---|---|
| Entry point | `server.ts` (HTTP) and `worker.ts` (queues and jobs) | `server.mongo.ts` |
| Data library | Prisma | Mongoose plus a Prisma-compatible client |
| Event delivery | BullMQ queue on Redis, separate worker | In-process event pump, no queue |
| Scheduler | BullMQ repeatable jobs | Database-backed scheduler (`job_runs`) |
| Schema changes | Numbered migrations | Collections and indexes created at start-up |
| Status | Builds, not deployed | Live |

## How modules are swapped at load time

`apps/api/src/mongo-mode.ts` is imported before anything else in `server.mongo.ts`. It does three things:

1. Sets `DB_PROVIDER=mongo` (several shared files branch on this) and gives defaults to the job settings (`JOBS_ENABLED` defaults to `false`, and `JOBS_ONLY` to the list of jobs the MongoDB API runs).
2. Defines a `SWAPS` map from an original file to its MongoDB replacement.
3. Hooks Node's module resolver (`Module._resolveFilename`). Whenever any file asks for a module in the map, the resolver quietly returns the replacement.

A few entries of the map show the idea:

```ts
const SWAPS = {
  'infrastructure/database/prisma': 'infrastructure/database/prisma.stub',
  'middleware/module.middleware':   'middleware/module.middleware.mongo',
  'shared/utils/access':            'shared/utils/access.mongo',
  'modules/auth/auth.service':      'modules/auth/auth.mongo',
  'modules/employees/employees.service': 'modules/employees/employees.service.mongo',
  'modules/payroll/payroll.service':     'modules/payroll/payroll.mongo',
  'infrastructure/notifications/notify': 'infrastructure/notifications/notify.shim',
  // ...
}
```

So when `leave.router.ts` imports `prisma` from `infrastructure/database/prisma`, it receives the stub, which hands back the MongoDB-backed client. When the employee router imports `employees.service`, it receives `employees.service.mongo.ts`. The router never changes.

Two details keep this from going wrong:

- **Replacement files read the original by absolute path.** Node caches modules by path, so a replacement that wants the original (for example the notification shim, which reuses the original sender) loads it using its absolute path; otherwise it would load itself.
- **The swap does not apply to files named `*.mongo.*`, `*.shim.*` or `*.stub.*`.** Those files are the replacements, and they need to see the real original modules when they ask.

Everything not in the `SWAPS` map is loaded unchanged, which means it still calls `prisma.<model>.<method>(...)`, and that goes through the next layer.

## The Prisma-compatible client on MongoDB

`infrastructure/database/prisma.mongo.ts` is the heart of the port. It exports an object called `prisma` whose methods look like Prisma's, but each call is turned into MongoDB operations. Because of it, large parts of the original business code (leave, attendance, expenses, exits, recruitment, performance, workplace, tax and more) run on MongoDB without being rewritten.

**It reads Prisma's own metadata.** Model names, field types, relations, defaults and unique keys come from the generated Prisma data model, so there is no second schema to keep in step. Collections keep the old table names, and ids stay UUID strings stored as `_id`.

**What it translates:**

| Prisma call | Behaviour on MongoDB |
|---|---|
| `findMany`, `findFirst`, `findUnique`, `count`, `aggregate`, `groupBy` | Filter and read, with `where` operators, `AND`/`OR`/`NOT`, and relation filters (`is`, `isNot`, `some`, `none`, `every`) |
| `include` and `select` (also nested, and `_count`) | Related records are attached to each result in the shape Prisma would return |
| `create`, `createMany`, `update`, `updateMany`, `upsert`, `delete`, `deleteMany` | Writes, with defaults and unique-key conflicts reported as Prisma-style errors |
| `increment`, `decrement`, `connect`, nested `create` | Supported |
| `$transaction` (array or function) | A MongoDB session and transaction |

**What it refuses (it throws rather than guess):** raw SQL, ordering by a related record's field (a database-side sort; some callers sort in memory after reading instead), implicit many-to-many relations and the `divide` operator. Postgres advisory locks (`pg_advisory_xact_lock`) are treated as no-ops because transactions cover the same need.

**The `ENABLED` set.** Only models listed in the `ENABLED` set are served. At the time of writing it holds 120 of the 137 models. A model joins the set only after its module has a passing MongoDB flow test. A request that reaches a model outside the set gets:

```json
{
  "success": false,
  "code": "NOT_AVAILABLE_ON_MONGO",
  "message": "<Model> is not available on the MongoDB version yet"
}
```

with HTTP status `501`. This is returned as a rejected promise through the normal error handler, so it can never crash the process.

**Start-up creation of collections.** `ensureEnabledModels()` creates every enabled collection and its indexes when the server starts. This matters because MongoDB cannot create a collection inside a transaction; without it a first write inside a transaction would fail at commit.

**One operation at a time per session.** A MongoDB session runs one operation at a time, so inside a transaction the client queues parallel queries instead of running them together.

## The 501 stub

`infrastructure/database/prisma.stub.ts` is one line: it re-exports `prisma` from `prisma.mongo.ts`. It is the file the swap points at. Its comment explains its job: models not yet enabled still answer `501 NOT_AVAILABLE_ON_MONGO`. The 17 models that are not enabled are mostly ones the code no longer reaches through Prisma: they are served by hand-written Mongoose models (roles, resource calendars, salary structure types and rule categories, grade bands, pay groups), embedded in their parent document (a user's roles, payslip lines and worked days, calendar days), or replaced by MongoDB-only collections (biometric devices and punches, company connections).

## The kinds of MongoDB files

| File shape | What it is |
|---|---|
| `x.mongo.ts` | A hand-written MongoDB version of an original file, with the same exports (`auth.mongo.ts`, `payroll.mongo.ts`, `contracts.mongo.ts`). Swapped in by the map. |
| `x.service.mongo.ts`, `x.router.mongo.ts` | The same idea, for a service or a router. |
| `x.shim.ts` | A wrapper that reuses the original and changes one thing (for example `notify.shim.ts` replaces the role lookup, because on MongoDB a person's roles are embedded in the user document). |
| `x.mongo.router.ts` | A router that exists **only** on MongoDB and is mounted in `app.ts` when `DB_PROVIDER=mongo` (helpdesk, timesheets, alumni, devices, geomark, tracking, assistant and others). |
| `x.mongo.check.ts` | A self-check run directly with Node, outside the server. |

## Rules and gotchas when adding a module

These come from real breakages and are written down so they are not repeated.

1. **Choose the route first.** If the Postgres module already works through `prisma.<model>`, enabling the model in `ENABLED` may be all that is needed, once a flow test passes. If it uses raw SQL or relation ordering, write a `*.mongo.ts` replacement and add it to `SWAPS`.
2. **Same export names, same response shapes.** A replacement is only valid if the router and the web app cannot tell the difference.
3. **A `*.mongo.ts` file that needs the compatible client must import `prisma.stub` explicitly.** Files with `.mongo` in the name are not swapped, so without the explicit import they would receive the real Prisma client.
4. **Files that call `notify`.** `notify()` is the original code running on the compatible client, with the role lookup replaced by `notify.shim.ts`. Because `*.mongo.ts` files are exempt from the swap, they would receive the original `notify` without the shim. A file that sends notifications is therefore named `*.mongo.router.ts`, not plain `*.mongo.ts`.
5. **Plan gate import.** A MongoDB-only router must import `requireFeature` from `middleware/module.middleware.mongo` directly. The swapped path once kept a stale 60-second plan cache after a company bought an add-on.
6. **Enable collections at start-up.** Add the model to `ENABLED` (or its Mongoose model to `ALL_MODELS`) so its collection and indexes exist before the first transaction.
7. **Do not run heavy things inside a transaction.** One operation at a time per session, and no collection creation.
8. **Keep TypeScript's heap normal.** Mongoose generics are written as `Schema<any>` on purpose; richer generics make `tsc` run out of memory.
9. **Money and dates.** Money is stored as a number and the API rounds to cents; date-only values are UTC midnight. See [Data model](/architecture/data-model).
10. **Events.** On MongoDB, record an event and let the pump deliver it ([Events and jobs](/architecture/events-and-jobs)). Do not enqueue to BullMQ.

## The state of the port

The MongoDB flavour is the production system and covers the whole product: sign-up and onboarding, employees and the employee record, contracts, leave, attendance, holidays, expenses, exits, salary structures, payroll (cycles, two approvals, off-cycle runs, flexi baskets, bank files, accounting export, revisions, pay reviews, tax overrides), tax filing and declarations, recruitment and the public careers page, performance and advanced appraisals, announcements, policies, grievances, forums, incentives, reports, automation, webhooks and API keys, plus the MongoDB-only applications (helpdesk, timesheets, confirmation, alumni, single sign-on, face and location check-in, GPS tracking, biometric terminals, the assistant).

What differs from the PostgreSQL flavour:

- **No queue worker.** Events are delivered by the in-process pump, and jobs run on the database-backed scheduler.
- **Scheduled jobs are opt-in.** They run only when `JOBS_ENABLED=true`; the set is controlled by `JOBS_ONLY`.
- **Some things are MongoDB-only.** Several modules (for example helpdesk, timesheets, alumni, devices) have no PostgreSQL version.
- **Some paths remain unavailable.** Anything that still needs raw SQL, or a model outside `ENABLED`, answers `501 NOT_AVAILABLE_ON_MONGO`.

> **Important:** The PostgreSQL flavour is kept as it was before the move. New features are built and tested on the MongoDB API, and several exist only there. Treat the MongoDB API as the only live one.

## Why this approach

- **Small blast radius.** Business rules, validation and permissions were not touched during the move, so behaviour is the same by construction.
- **Honest gaps.** A not-yet-ported path says `501` rather than returning empty lists that look like real data.
- **One schema source.** Because the compatible client reads Prisma's metadata, the field list and relations are written once.
- **A reversible choice.** The database is a connection string and a mode switch; nothing in the HTTP contract names the database.

The cost of this approach is a layer of indirection that new developers must learn, which is why the rules above exist. See also [Repository layout](/architecture/repository-layout) and [Data model](/architecture/data-model).
