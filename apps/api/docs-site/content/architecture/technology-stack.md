---
title: Technology stack
description: Every technology MarichiHR uses, with the version declared in the repository and the reason it was chosen.
order: 2
---

**In short.** MarichiHR is written end to end in TypeScript. The browser app uses React, the API uses Express on Node.js 22, production data lives in MongoDB, and the supporting pieces (PDF rendering, email, file storage, scheduling) are small, widely used libraries. The versions below are the ranges declared in the `package.json` files of the repository; the exact installed versions are pinned in `package-lock.json`.

> **Note:** Version numbers are the semver ranges in `package.json` (a leading `^` means "this version or a newer compatible one"). They describe the code in the repository, not a statement about every running instance.

## Web application

| Technology | Version | Why it is used |
|---|---|---|
| React | ^19.2 | The user interface library. A large ecosystem and a component model that suits a screen-heavy business application. |
| React DOM | ^19.2 | Renders React in the browser. The app starts in `StrictMode`, which helps catch unsafe side effects early. |
| TypeScript | ~6.0 | Static typing across the web app. The production build runs `tsc -b` first, so type errors stop the build. |
| Vite | ^8.3 | Development server and production bundler. Fast rebuilds, and every page is split into its own lazy-loaded chunk. |
| React Router | ^7.18 | Client-side routing, with route guards by role and installed app ([Frontend](/architecture/frontend)). |
| TanStack Query | ^5.104 | Fetching, caching and refreshing API data, so screens stay simple and the server stays the source of truth. |
| Axios | ^1.20 | HTTP client with interceptors that attach the access token and refresh it once on a `401`. |
| React Hook Form + zod resolvers | ^7.89 / ^5.9 | Forms with schema validation on the client. |
| zod | ^4.6 | One validation vocabulary on both sides (the API uses the same library). |
| GSAP | ^3.15 | The motion language of the app (cards rising in, numbers counting up). Respects "reduce motion". |
| Swapy | ^1.0 | Drag-to-swap cards on the dashboard. |
| Mapbox GL JS | ^3.35 | The field-tracking map, loaded as a separate chunk only when that page opens. |
| @vladmandic/human | ^3.3 | Face reading *in the browser* for face check-in. The models are served from the app's own files, so no outside service sees a face. |
| qrcode | ^1.5 | Draws QR codes (for example for QR clock-in and two-step setup). |
| date-fns | ^4.4 | Date formatting helpers. |
| oxlint | ^1.81 | Fast linting. |
| socket.io-client | ^4.8 | Declared as a dependency but **not used** by the current code. |

Fonts are Outfit (headings) and Inter (body text). There is no CSS framework: the look comes from one hand-written stylesheet of design tokens ([Frontend](/architecture/frontend)).

## API

| Technology | Version | Why it is used |
|---|---|---|
| Node.js | 22 (the Docker image is `node:22-bookworm-slim`) | The runtime. Same language as the web app, mature, long-term supported. |
| Express | ^5.2 | The HTTP framework. Express 5 handles errors from asynchronous handlers correctly. |
| TypeScript | ^6.0 | Typed API code, compiled to `dist/` for production. |
| zod | ^4.6 | Validation of every request body, query and parameter set. |
| jsonwebtoken | ^9.0 | Signs and verifies the short-lived access tokens. |
| bcryptjs | ^3.0 | Hashes passwords (bcrypt). Pure JavaScript, so it builds on any host. |
| helmet | ^8.3 | Protective HTTP headers. |
| cors | ^2.8 | Allows the web app's origin only. |
| morgan | ^1.12 | Request logging in development. |
| multer | ^2.4 | Receives file uploads (receipts, CVs, photos, documents). |
| mathjs | ^15.2 | A **sandboxed** expression evaluator for salary-rule formulas. Rules never use `eval`. |
| @anthropic-ai/sdk | ^1.12 | Powers the assistant through the Messages API. |
| dayjs | ^1.11 | Date arithmetic where time zones matter. |
| uuid | ^14 | Generates record ids. |
| passport, passport-google-oauth20, passport-jwt | ^0.7 / ^2.0 / ^4.0 | Support for Google sign-in, which is built but switched off by default. |

## Data

| Technology | Version | Why it is used |
|---|---|---|
| MongoDB Atlas | managed service | The production database. Flexible documents suit embedded children (payslip lines, a user's roles), and Atlas provides encrypted storage, replication and snapshots. |
| Mongoose | ^9.12 | The MongoDB driver layer, with schemas for the core collections and index management. |
| Prisma Client | ^5.22 | In the MongoDB API, Prisma is used only for its generated *model metadata*: a compatibility layer reads it to translate old Prisma calls into MongoDB operations. See [Two database modes](/architecture/two-database-modes). |
| Prisma + PostgreSQL | ^5.22 | The original data layer, kept for the Postgres flavour of the API (137 models, 59 migration folders). Not the production database. |
| ioredis | ^6.0 | The Redis client, used for rate limits and counters (and by BullMQ on the Postgres flavour). |

## Background work

| Technology | Version | Why it is used |
|---|---|---|
| In-process event pump | own code | Delivers recorded domain events to handlers, automation rules and webhooks every 5 seconds. No broker to operate. |
| Database-backed scheduler | own code, uses cron-parser ^5.10 | Runs nightly and hourly jobs. The timetable is a collection in MongoDB, so a Redis problem can never stop payroll-related jobs, and several servers never run the same slot twice. |
| BullMQ | ^6.3 | Job queues for the **Postgres** flavour only. The MongoDB API does not use it. |
| web-push | ^3.6 | Browser push notifications. Built, but off unless enabled and configured. |

## Documents and PDF

| Technology | Version | Why it is used |
|---|---|---|
| Puppeteer | ^25.12 | Renders HTML to PDF with headless Chromium: payslips, certificates, letters. In Docker it uses the system Chromium rather than downloading its own. |
| Chromium (system package) | from Debian | Installed in the API image together with fonts. A check in CI confirms Chromium starts. |
| @aws-sdk/client-s3 and s3-request-presigner | ^3.1149 | Reads and writes files in any S3-compatible bucket and creates the short-lived signed links used for downloads. |
| Cloudinary SDK | ^2.11 | An alternative storage provider that can be selected with a setting. |

## Email and messaging

| Technology | Version | Why it is used |
|---|---|---|
| nodemailer | ^10.0 | Sends email over SMTP with a pooled connection. A transport that cannot connect gives up after about ten to twenty seconds, so one blocked mail server cannot hold up other notifications. |
| WhatsApp (approved templates) | HTTP API | WhatsApp messages use pre-approved templates only. They go either straight to Meta's WhatsApp Cloud API or through the Marichi Talks service (`WHATSAPP_PROVIDER=marichitalks`). Off until configured. |
| SMS adapters | own code | Africa's Talking and Twilio adapters exist behind one interface. |

How these fit together is explained in [Notifications](/architecture/notifications) and [Outside services](/integration/external-services).

## Hosting

| Technology | Role |
|---|---|
| Vercel | Hosts the static web app. `vercel.json` rewrites every path to the single-page app, serves the public landing page at `/`, and keeps the service worker uncached so a new deploy is picked up on the next load. |
| Railway | Runs the API container. The configuration (`railway.mongo.json`, `deploy/railway/api-mongo.json`) builds `apps/api/Dockerfile`, starts `node dist/server.mongo.js`, health-checks `/health` and restarts on failure. |
| MongoDB Atlas | Database. |
| A hosted Redis | Rate-limit counters. |
| An S3-compatible bucket | Private file storage. |
| Google Cloud Run (prepared) | A deployment to Cloud Run exists as a workflow and a hand-over guide for a future move. It targets the PostgreSQL flavour and is **not** how production runs today. |

## Build and delivery

| Technology | Why it is used |
|---|---|
| npm workspaces | One repository, three packages (`apps/api`, `apps/web`, `packages/database`), one install, one lockfile. |
| Docker | `apps/api/Dockerfile` (multi-stage: build, then a slim runtime with Chromium) and an nginx-based image for the web app. |
| GitHub Actions | `.github/workflows/deploy-gcp.yml` installs, type-checks, builds both apps, runs the self-checks and builds the images on every push and pull request. The deploy jobs run only when Google Cloud is configured. |
| A local `pre-push` hook | Refuses a push when either production build fails, because the web build (`tsc -b`) is stricter than a plain type check. |

## Testing

| Technology | How it is used |
|---|---|
| HTTP flow tests | Plain Node scripts in `apps/api/tests/http/` (110 test files plus helpers) that call a running API over HTTP, make assertions with a tiny helper (`lib.js`) and clean up their own test company. No test framework is needed. |
| Inline self-checks | Non-trivial logic carries a small `if (require.main === module)` block with `console.assert`, which CI runs for the integration files. |
| Load test | `tests/load/load-test.js`. |
| Type checks | `tsc --noEmit` for both apps; the production builds are the real gate. |

More detail is in [Testing](/operations/testing).

## Why this combination

- **One language everywhere.** TypeScript on both sides, and zod validation shared in spirit, means fewer translation errors between front and back.
- **Few moving parts to operate.** No broker, no search engine, no separate worker on the production flavour. Each extra component is something that can fail at night.
- **Standard parts.** Express, React, MongoDB, S3, SMTP, OIDC: a new engineer or a client's IT team already knows them.
- **Replaceable edges.** Storage, email, SMS and tax filing sit behind small interfaces, so each can be swapped for another provider without touching business code.
- **No lock-in on the data layer.** The database is a connection string; the same business code runs on MongoDB or PostgreSQL (see [Two database modes](/architecture/two-database-modes)).
