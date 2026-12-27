---
title: Architecture overview
description: The big picture of MarichiHR, covering its components, deployment topology, request flow, module structure and design principles.
order: 1
---

**In short.** MarichiHR is a *modular monolith*: one web application, one API program and one database, with the API divided into clearly separated business modules. It is not a set of microservices. Every record belongs to a company and every query is filtered by that company. Work that should not block a request (notifications, webhooks, nightly jobs) is handed to an in-process event pump and a database-backed scheduler.

## The components

| Component | What it is | Where it runs in production |
|---|---|---|
| **Web app** | A React single-page application. It is static files plus a service worker; all data comes from the API. | Vercel (static hosting) |
| **API** | A Node.js 22 / Express 5 program written in TypeScript. It holds all business rules, access control and integrations. | Railway, as a container built from `apps/api/Dockerfile`, started with `node dist/server.mongo.js` |
| **Database** | MongoDB, accessed through Mongoose and a thin Prisma-compatible layer. | MongoDB Atlas |
| **Redis** | A small key-value store used only for rate limits and short counters (failed sign-ins, assistant usage, API-key rates). If Redis is slow or down, those checks fail open and the request carries on. | A hosted Redis instance |
| **Event pump** | A loop inside the API process that, every 5 seconds, claims recorded domain events and delivers them to handlers, automation rules and webhooks. | Inside the API process |
| **Scheduler** | A loop inside the API process that runs nightly and hourly jobs. Its timetable lives in the database (collection `job_runs`), not in Redis. | Inside the API process, when `JOBS_ENABLED=true` |
| **File storage** (optional) | Private object storage for documents, receipts, photos and CVs. Files are never public; downloads use short-lived signed links. | An S3-compatible bucket |
| **PDF engine** | Headless Chromium (through Puppeteer) renders payslips and letters to PDF. | The system Chromium installed in the API image |
| **Outside services** | SMTP email, WhatsApp templates, the Anthropic API (assistant), Mapbox (maps in the browser), an OpenID Connect provider if a company uses single sign-on. | Third-party services |

> **Note:** The older PostgreSQL flavour of the API also used BullMQ queues on Redis and a separate worker process. The MongoDB API does not: delivery and scheduling are in-process and backed by the database. See [Two database modes](/architecture/two-database-modes).

### What is not in the picture

There is **no separate API gateway** (authentication and rate limits live inside the API; the hosting platform provides the public edge and TLS), **no message broker**, and **no real-time socket server** in the MongoDB API. The browser polls for fresh data (for example the notification bell and the sidebar counts) and refetches after changes.

## Deployment topology

```mermaid
flowchart LR
  U[Browser or phone] -->|HTTPS static files| V[Vercel web app]
  U -->|HTTPS JSON| A[API on Railway]
  A --> M[(MongoDB Atlas)]
  A --> R[(Redis)]
  A --> S[(Object storage)]
  A --> X[SMTP and WhatsApp]
  A --> AI[Anthropic API]
  T[Biometric terminals] -->|plain HTTP push| F[Small HTTP forwarder]
  F -->|HTTPS| A
  O[Outside systems] -->|API key and webhooks| A
```

The browser loads the web app from Vercel and then calls the API directly; the API address is baked into the web build as `MARICHI_API_URL`. Cross-origin calls are allowed only from the origin named in `CLIENT_URL` (CORS). Outside systems also talk straight to the API. Many biometric terminals can only speak plain HTTP while the API host answers HTTPS only, so a one-file forwarder (`deploy/http-forwarder`) running on a small always-on machine passes the terminal's push on, unchanged, over HTTPS. The forwarder stores nothing and forwards only the terminal paths (see [Time devices](/modules/time-devices)). The full deployment procedure is in [Deployment](/operations/deployment).

## How a request flows

Every call from the web app, from an outside system or from a terminal enters the same Express application (`apps/api/src/app.ts`) and passes through the same chain of checks.

```mermaid
sequenceDiagram
  participant B as Browser
  participant API as Express app
  participant MW as Middleware chain
  participant SV as Service
  participant DB as MongoDB
  participant EV as Event pump
  B->>API: HTTPS request with bearer token
  API->>MW: helmet, CORS, response redaction, body parser
  MW->>MW: authenticate, then app gate and plan gate
  MW->>MW: permission check, then zod validation
  MW->>SV: controller calls the service with the company id
  SV->>DB: queries filtered by tenantId
  SV->>DB: record audit entry and domain event
  SV-->>B: JSON response
  EV->>DB: claim pending event, run handlers
  EV->>B: notification, webhook, automation
```

In words:

1. **Security headers and CORS.** `helmet` adds standard protective headers; `cors` accepts only the configured web origin.
2. **Response redaction.** A small wrapper removes any JSON key named `bankAccountNo` from every response, however the record was loaded. This is defence in depth on top of the rule that the API only ever returns the last four digits.
3. **Parsing.** JSON bodies up to 10 MB. Biometric terminal routes (`/iclock`, `/hik`) are mounted *before* the parsers because those devices send plain text or XML.
4. **Authentication.** `authenticate` verifies the JWT bearer token. It also enforces several "you must do this first" states: a temporary password must be replaced, an admin whose company requires two-step sign-in must set it up, a person with a critical policy waiting must accept it, and a former employee with an alumni-only login may open only the alumni page. A revoked person is refused with `ACCESS_REVOKED`.
5. **App and plan gates.** `requireModule('payroll')` answers `403 MODULE_DISABLED` if the company has not installed that app; `requireFeature('api')` answers `403 NOT_IN_PLAN` if the plan lacks the feature.
6. **Permission check.** `requirePermission('leave:approve')` maps the caller's roles to permissions (see [Roles and permissions](/security/roles-and-permissions)).
7. **Validation.** `validate(schema)` runs a zod schema over body, query and parameters. Unknown keys in request bodies are rejected or stripped, never passed on.
8. **Service.** The controller calls a service with the caller's company id. The service applies business rules, reads and writes the database, records an audit entry for sensitive changes and records a **domain event** for things other modules care about.
9. **Response or error.** Success is `{ "success": true, "data": ... }`. Errors come back through one error handler as `{ "success": false, "code": "...", "message": "..." }`, with `400 VALIDATION_ERROR` carrying per-field messages. Unexpected failures give a plain `500 INTERNAL_ERROR` without internals.
10. **After the response.** The event pump later claims the recorded event and runs notification handlers, automation rules and webhook deliveries.

An example of what a client sees when an app is not installed:

```json
{
  "success": false,
  "code": "MODULE_DISABLED",
  "message": "The payroll app is not installed for your company"
}
```

## Module structure of the API

The API is organised by business area under `apps/api/src/modules/<name>/`, with shared plumbing next to it:

```text
apps/api/src
  app.ts              builds the Express app and mounts every router under /api/v1
  server.mongo.ts     production entry point
  mongo-mode.ts       swaps modules for their MongoDB versions at load time
  middleware/         authenticate, permissions, validation, app and plan gates, errors
  modules/            one folder per business area (employees, leave, payroll, ...)
  infrastructure/     database, events, jobs, notifications, storage, health, auth
  integrations/       outside-service adapters (DigiTax, filing adapters)
  shared/utils/       access rules, dates, crypto, CSV, pagination, small helpers
```

Most modules follow the same shape: a **router** (URL and permission per route), a **schema** (zod validation), a **controller** (translates HTTP into a service call) and a **service** (the business rules). Modules that exist only on MongoDB are written as `*.mongo.router.ts` files that carry their own routes. The complete folder tour is in [Repository layout](/architecture/repository-layout).

Modules talk to each other in two ways only: by calling another module's service for a direct question ("does this person have approved leave today?"), or by recording a domain event for something others may react to ("payroll cycle disbursed"). They do not reach into each other's collections casually; the compatible database layer and the access helpers give one place to enforce company scoping.

## Design principles

**A modular monolith, on purpose.** One deployable unit is simpler to run, test and secure than a fleet of services, and it keeps transactions simple (a payroll run and its audit entry commit together). Modules still have clear boundaries, and each can be switched on or off per company. The honest consequence: modules cannot be *deployed* independently. See [Limitations](/reference/limitations).

**Everything is scoped to a company.** A request carries the company id inside its signed token. Services load a record by id *and* company id, and answer "not found" for another company's record, so even guessing an id reveals nothing. [Multi-tenancy](/architecture/multi-tenancy) covers this in depth.

**The API is the product.** The web app uses the same API as outside systems; there is no private back door. That is also why the frontend could be replaced without touching the backend.

**Events for cross-module flows.** When a payroll run is disbursed, payroll does not call notifications, news posts and the accounting push directly. It records a `payroll.cycle.disbursed` event. Handlers pick it up, and they must be *idempotent* (safe to run twice), because events can be retried. See [Events and jobs](/architecture/events-and-jobs).

**Fail soft on helpers, fail hard on money and access.** Redis, email and WhatsApp problems never stop a sign-in or a request: rate-limit checks fail open and notifications are retried or held. By contrast, a payroll write, a permission check or an encryption key error stops the operation rather than guess.

**Validate at the edge, never trust the body.** Every write goes through a zod schema. Request bodies are never spread straight into the database.

**Archive, do not delete.** People, contracts, structures and types carry an `active` flag. Payslips of a disbursed run are immutable. The audit log keeps old and new values.

**Honest degradation.** If a feature is not built on the production database, the API answers `501 NOT_AVAILABLE_ON_MONGO` instead of crashing or returning empty data. This is described in [Two database modes](/architecture/two-database-modes).

## Where to go next

- The versions and reasons behind each technology: [Technology stack](/architecture/technology-stack).
- Folders, conventions and how a new module is written: [Repository layout](/architecture/repository-layout).
- How data is stored: [Data model](/architecture/data-model).
- The browser side: [Frontend](/architecture/frontend).
- Security as a whole: [Security overview](/security/overview).
