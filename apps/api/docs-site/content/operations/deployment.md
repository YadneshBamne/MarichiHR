---
title: Deployment
description: Where MarichiHR runs in production, how a change travels from a developer's laptop to the live system, the container image, the health endpoints, and what is needed to run it somewhere else.
order: 1
---

**In short.** The production system has five moving parts: a static web app on **Vercel**, the API on **Railway** (started from the MongoDB entry point), the data in **MongoDB Atlas**, a small **Redis** at Upstash, and outside services for email (**Mandrill**) and WhatsApp (**Marichi Talks**). A change is pushed to a development repository, copied to a deployment fork, and both hosts rebuild from the fork. A second route, to Google Cloud Run, is prepared in the repository but has not been used for production.

## The production topology

```mermaid
flowchart LR
    U[Browser or phone] --> W[Vercel: web app]
    U --> A[Railway: API]
    W -. calls .-> A
    A --> M[(MongoDB Atlas)]
    A --> R[(Upstash Redis)]
    A --> E[Mandrill email]
    A --> T[Marichi Talks WhatsApp]
    A --> S[Document storage S3 or Cloudinary]
```

| Part | Service | What it does |
|---|---|---|
| Web app | Vercel | Serves the React single-page app as static files; `apps/web/vercel.json` rewrites every path to `index.html` and `/` to the landing page. The API address is baked into the build (`MARICHI_API_URL`) |
| API | Railway | One Node.js process started with `node dist/server.mongo.js`: HTTP API, the in-process event pump, and (when switched on) the job scheduler |
| Database | MongoDB Atlas | All company data, the job timetable, and the separate backup database (see [Backups](/operations/backups)) |
| Redis | Upstash | Short-lived counters only: sign-in and sign-up rate limits, one-time codes for single sign-on, job-run throttling. It holds nothing that cannot be rebuilt |
| Email | Mandrill | Sent over HTTPS (the host blocks SMTP). See [Notifications](/architecture/notifications) |
| WhatsApp | Marichi Talks | Template messages through its campaign API |
| Files | S3-compatible storage (Filebase) or Cloudinary | Uploaded documents and photos, private, handed out through short-lived signed links. Without a provider configured, uploads answer "Document storage isn't set up yet" |

The API is a **single process**. There is no separate worker service on the MongoDB path: the event pump and the scheduler run inside it. That keeps the system small and cheap to run; the price is that a very heavy job shares the process with web requests (see [Events and jobs](/architecture/events-and-jobs)).

> **Note:** Which Atlas region and which Railway region are used is chosen in those hosts' dashboards and is not recorded in the repository. The API reports its Railway region on the health page (`region`) when the host provides it.

## How a release flows

```mermaid
flowchart LR
    D[Developer laptop] -->|tests and builds, then push| R1[Development repo]
    R1 -->|Sync fork| R2[Deployment fork]
    R2 --> RW[Railway rebuilds API]
    R2 --> V[Vercel rebuilds web]
```

1. **Develop and check locally.** A local git hook (`pre-push`) runs both production builds (`npm run build -w web` and `npm run build -w @marichihr/api`) and refuses the push if either fails. The web build is stricter than the type check (it also rejects unused variables), which is why it is run in full. See [Testing](/operations/testing).
2. **Push to the development repository** (`main`, fast-forward only, no history rewriting).
3. **Sync the deployment fork.** The hosts do not watch the development repository. They watch a **fork** which the owner updates with GitHub's "Sync fork". Nothing reaches production until that is done, which is a deliberate human step.
4. **Railway and Vercel rebuild** from the fork. Railway builds the Docker image and replaces the running service once the health check passes; Vercel builds the static site.

### The "watch path" rule

A host rebuilds only when a change touches files it watches. A commit that changes only documentation, the web app, or other folders may not trigger an API rebuild. When the API must be rebuilt without a code change, a harmless edit inside the API folder is committed (the repository history shows exactly this: a one-line comment added to `apps/api/src/server.mongo.ts` "so the host rebuilds the API from the latest code"). If a deploy does not seem to update, check first whether the commit touched the API folder, then whether the fork was synced. See [Monitoring](/operations/monitoring).

## The Docker image

`apps/api/Dockerfile` builds from the repository root in two stages:

- **Build stage** (`node:22-bookworm-slim`): installs only the API, database and root workspaces with `npm ci`, runs `prisma generate` and `npm run build` (the TypeScript compile). Puppeteer's own Chrome download is skipped.
- **Run stage**: installs the system **Chromium** and fonts (payslip PDFs are drawn with a headless browser, `PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium`), copies the build, runs as the unprivileged `node` user, listens on `PORT` (default 8080) and starts `node dist/server.js` by default.

The default command is the Postgres entry. **Railway overrides it** with the start command `node dist/server.mongo.js` (set in `deploy/railway/api-mongo.json`, and in the service settings). The same image therefore serves both database modes (see [Two database modes](/architecture/two-database-modes)).

The web app has its own image (`apps/web/Dockerfile`: a build stage, then nginx with single-page-app fallback and long cache headers for hashed assets). It requires the build argument `MARICHI_API_URL` and fails without it. Production uses Vercel instead of this image.

## Railway configuration

`deploy/railway/api-mongo.json` records the service settings:

| Setting | Value |
|---|---|
| Builder | Dockerfile `apps/api/Dockerfile`, repository root as the build context |
| Start command | `node dist/server.mongo.js` |
| Health check | path `/health`, timeout 300 seconds (the first start creates collections and indexes in Atlas and can take 30 to 90 seconds) |
| Restart policy | on failure, at most 5 retries |

Do not set `PORT`; Railway provides it. The settings in the file are a record; the live values are in Railway's service settings. `deploy/railway/worker.json` describes a separate worker service that is **only for the Postgres path** and is not used on MongoDB.

On start the MongoDB server: refuses to start in production unless `BANK_ENCRYPTION_KEY` is exactly 64 hex characters (a wrong key would otherwise fail later and confusingly), connects to MongoDB, creates every collection and index it needs, builds the app, starts listening, starts the event pump and, if `JOBS_ENABLED=true`, the scheduler.

## Health endpoints

| Endpoint | Purpose | Notes |
|---|---|---|
| `GET /health` | Liveness: is the process up? | Always 200 and instant, no database call, so a slow database never makes the host restart a healthy process. **This is what Railway checks.** A browser gets a status page; any other client gets JSON |
| `GET /health/status` | The same data as JSON, with 90 samples of history | Components (API, database, Redis) with state and milliseconds, build id, region, uptime, memory, and which features are configured (never their values) |
| `GET /health/ready` | Readiness for load balancers and uptime monitors | Pings the database **and** Redis; answers **503** if either fails |

Because readiness includes Redis, an Upstash outage turns `/health/ready` red even though the API keeps serving (the code uses Redis only for non-essential counters and continues without it). Monitors should be chosen accordingly. See [Monitoring](/operations/monitoring).

## CORS, CLIENT_URL and the proxy

The API accepts browser requests from **one origin**: the value of `CLIENT_URL` (with credentials). It must match the web app's address exactly, including `https://` and with no trailing slash; a mismatch shows up as browser CORS errors, not as an API error. `APP_URL`, if set, is used instead of `CLIENT_URL` when building links in emails. `TRUST_PROXY` (default 1 hop in production) makes the API read the client's address from the host's proxy header; without it, rate limits would see only the proxy's address. The API also sets standard security headers with Helmet.

## Build and start commands

| Task | Command |
|---|---|
| Install | `npm ci` at the repository root (npm workspaces; npm only) |
| Build the API | `npm run build -w @marichihr/api` (TypeScript compile, then a Chrome check that is skipped when `PUPPETEER_SKIP_DOWNLOAD` or `PUPPETEER_EXECUTABLE_PATH` is set) |
| Build the web app | `npm run build -w web` (needs `MARICHI_API_URL`) |
| Start the MongoDB API | `node dist/server.mongo.js` (in `apps/api`) |
| Develop the MongoDB API | `npm run dev:mongo -w @marichihr/api` |

## Region and latency

Every request that touches data costs database round trips, so **distance between the API and the database dominates speed**. The earlier Postgres setup measured 250 to 400 ms per round trip from India to a US database, which made every extra query visible. The rules that follow: put the API and the database in the same region, keep Redis there too, and put them near the users (for Zambian users the prepared Google Cloud plan recommends Johannesburg). Hot write paths batch many writes into one statement for this reason.

## The prepared Google Cloud route

`.github/workflows/deploy-gcp.yml` ("CI and deploy (Cloud Run)") is a complete CI/CD pipeline that runs on every push and pull request: install, both production builds, five self-checks, and Docker builds of both images (including a check that Chromium starts). Deploying needs nine repository **variables** (project, region, workload-identity provider, service accounts, SQL instance, network, subnet, API URL) and **no GitHub secrets**: it signs in to Google with Workload Identity Federation and the app reads secrets from Secret Manager (names listed in `deploy/gcp/secrets.txt`; plain settings in `deploy/gcp/env.yaml`). Until `GCP_PROJECT_ID` exists, only the test and image jobs run. The full guide is `docs/deploy/gcp-handover.md`.

> **Important:** This pipeline was written for the **Postgres** API: it runs `prisma migrate deploy` as a job, deploys a separate worker (`dist/worker.js`) with Redis queues, and uses Cloud SQL. Using it for the MongoDB API would need changes: start command `node dist/server.mongo.js`, no migrate job, `MONGO_URI` and `MONGODB_DB` in place of the database URLs, and `JOBS_ENABLED=true` on exactly the instance(s) that should run jobs. It has not been used for production.

## What is needed to deploy elsewhere

Any host that runs a Docker image or Node 22 will do. The requirements are:

1. A **MongoDB replica set** (Atlas or self-managed). Transactions are used for sign-up and several workflows, and they need a replica set.
2. A **Redis** instance reachable through `REDIS_URL` (the API will not start without the variable).
3. The start command `node dist/server.mongo.js`, the health path `/health`, and a persistent restart policy.
4. The environment variables in [Configuration](/operations/configuration): at minimum the core, auth and encryption groups.
5. Chromium on the machine for payslip PDFs (the image includes it).
6. A static host for the web app built with the right `MARICHI_API_URL`, and `CLIENT_URL` on the API set to that host's address.
7. Optional services (email, WhatsApp, file storage, the assistant) as needed.

## Limits

- One API process: scaling out is possible (claims and the event pump are safe across servers) but untested at large scale; the in-memory caches then lag by up to a minute.
- The fork-and-sync release step is manual, so a release is only as fast as the owner's sync.
- The MongoDB production setup is not described by infrastructure-as-code in the repository; the Railway file is a record, not an enforced configuration.

## The documentation site

This documentation is part of the API service, not a separate site. The API serves it at `/docs` (for example `https://<api-host>/docs/`), next to the integration API guide at `/api/v1/docs`.

- **Where the files live.** The pages are markdown files in `apps/api/docs-site/content`. The site around them is a Next.js project in the same folder, exported as plain static files.
- **How it gets into production.** The API's Dockerfile builds the site during every deploy and keeps only the finished files in the image. Because the folder is inside `apps/api`, a change to a page triggers the same Railway rebuild as an API change.
- **If the site fails to build.** The API still deploys. `/docs` then answers that the site has not been built, and the build log shows a warning.
- **How it is served.** A small router (`src/modules/docs/docs-site.router.ts`) hands out the files. It adds a strict security policy (scripts and styles from this server only, no framing) and caches the build files for a long time and the pages for a few minutes. No sign-in is needed to read it.
- **Working on it locally.** `npm run dev:docs` in `apps/api` runs the site on its own at `http://localhost:3100/docs`. `npm run build:docs` builds it so the API can serve it.
