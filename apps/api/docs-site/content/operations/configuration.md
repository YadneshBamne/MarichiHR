---
title: Configuration reference
description: Every environment variable the MarichiHR API and web app read, grouped by purpose, with what it does, its default and whether it is required. Names and meanings only, never values.
order: 2
---

**In short.** MarichiHR is configured entirely through environment variables: the API reads them at start-up (locally from `apps/api/.env`, in production from the host's settings), and the web app reads two at build time. This page lists them by group. It gives names and meanings only. Real values are secrets and live only in the host's settings and in the untracked `.env` file; `apps/api/.env.example` holds placeholders.

> **Important:** Never put a real value in the repository, in a chat or in a ticket. The development repository is public. Secrets are generated on the owner's machine and pasted straight into the host.

How to read the tables: **Required** means the API will not run correctly in production without it. "Default" is what the code uses when the variable is unset. Most variables are read when the process starts, so changing one needs a restart (Railway restarts the service when variables change).

## Core

| Name | What it does | Default | Required |
|---|---|---|---|
| `NODE_ENV` | `production` turns on production behaviour (stricter checks, proxy trust, refuses test-only features) | `development` | Yes in production |
| `PORT` | Port the API listens on. Hosts like Railway set it themselves | 4000 (8080 in the Docker image) | No |
| `CLIENT_URL` | The one browser origin allowed by CORS; also the base of links in emails. Must match the web address exactly, no trailing slash | `http://localhost:5173` | Yes |
| `APP_URL` | Base address used for links in emails and WhatsApp, when different from `CLIENT_URL` | falls back to `CLIENT_URL` | No |
| `API_PUBLIC_URL` | The API's own public address, used to build single-sign-on and connection callback addresses | taken from the request | No |
| `TRUST_CF_CONNECTING_IP` | Set to `true` only when the host really sits behind Cloudflare: then the `CF-Connecting-IP` header is believed for rate limits. Anywhere else leave it unset, because that header can be faked | unset (ignored) | No |
| `TRUST_PROXY` | How many proxy hops to trust for the client address (used by rate limits and audit) | 1 in production, 0 otherwise | No |
| `MONGO_URI` | MongoDB connection string | none | **Yes** (MongoDB API) |
| `MONGODB_DB` | Database name | `marichihr` in the example file | **Yes** |
| `REDIS_URL` | Redis connection URL. The code refuses to load without it | none | **Yes** |
| `DB_PROVIDER` | Set to `mongo` automatically by the MongoDB entry point (`mongo-mode.ts`). Do not set by hand | `mongo` on `server.mongo.js` | No |
| `DATABASE_URL`, `DIRECT_URL` | Postgres connection strings, used only by the older Postgres API | none | Postgres mode only |
| `PRISMA_LOG_QUERIES` | Log every query (noisy) on the Postgres path | `false` | No |
| `PAYROLL_CONCURRENCY` | How many people a payroll run computes at the same time | 8 | No |
| `QUEUE_PREFIX` | Key prefix for Redis queues; servers sharing one Redis need different values. Used by the Postgres path | `bull` | No |
| `HEALTH_SAMPLE_SECONDS` | How often the health page samples the database and Redis (minimum 30) | 120 | No |

## Authentication and sessions

| Name | What it does | Default | Required |
|---|---|---|---|
| `JWT_ACCESS_SECRET` | Secret that signs access tokens. Long and random | none | **Yes** |
| `JWT_ACCESS_EXPIRES_IN` | Lifetime of an access token | `15m` | No |
| `JWT_REFRESH_SECRET`, `JWT_REFRESH_EXPIRES_IN` | Present in the example file and older notes; the MongoDB API does not read them. Refresh tokens there are opaque, stored server-side, and last 30 days | n/a | No |
| `GOOGLE_SIGNIN_ENABLED` | Turns on "Sign in with Google" (built, off by default) | `false` | No |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Google OAuth client, only when Google sign-in is on | none | If enabled |
| `SSO_ALLOW_PRIVATE` | Tests only: lets single sign-on talk to a provider on a private address. Refused in production | unset | Never in production |
| `PLAN_SELF_CHANGE` | Tests only: lets a company change its own plan. Ignored in production | unset | Never in production |

Single sign-on settings per company (provider, client id, encrypted secret) are stored in the database, not in the environment. See [Single sign-on](/integration/sso) and [Authentication](/security/authentication).

## Encryption

| Name | What it does | Default | Required |
|---|---|---|---|
| `BANK_ENCRYPTION_KEY` | AES-256-GCM key for bank account numbers, identity numbers, MFA secrets and stored provider secrets. **Exactly 64 hexadecimal characters.** In production the API refuses to start otherwise | none | **Yes** |

> **Important:** Never change `BANK_ENCRYPTION_KEY` for existing data, and keep a backup of it away from the server. Without the exact key, encrypted fields cannot be read, even from a perfect database backup. It also protects backups unless a separate backup key is set (below).

## Email

| Name | What it does | Default | Required |
|---|---|---|---|
| `EMAIL_TRANSPORT` | `log` (print only), `smtp`, `mandrill` (HTTPS) or `resend` | `log` | Yes, to send real email |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | SMTP relay (Mandrill's SMTP: host `smtp.mandrillapp.com`, port 587, secure `false`) | port 587 | For `smtp` |
| `SMTP_USER`, `SMTP_PASS` | SMTP login. A Mandrill SMTP password is also its API key | none | For `smtp`/`mandrill` |
| `SMTP_FROM`, `SMTP_FROM_NAME` | The sender address and display name (also used by the Mandrill transport) | name `MarichiHR` | Yes, to send |
| `MANDRILL_API_KEY` | Mandrill key for the HTTPS transport; falls back to `SMTP_PASS` | `SMTP_PASS` | No |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend service key and sender | none | For `resend` |

## Notifications

| Name | What it does | Default | Required |
|---|---|---|---|
| `NOTIFY_CHANNELS` | Comma list of channels the server offers: `email`, `whatsapp`, `sms` | `email` | No |
| `WHATSAPP_PROVIDER` | `marichitalks` to send through Marichi Talks; empty for Meta's Cloud API | empty | No |
| `MARICHITALKS_API_KEY` | Marichi Talks account key | none | For that provider |
| `MARICHITALKS_URL` | Overrides the Marichi Talks address (tests) | its public address | No |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Meta Cloud API credentials, for the direct route | none | For that route |
| `WHATSAPP_TEMPLATE_LANG` | Language code of the templates on the Meta route | `en` | No |
| `WHATSAPP_TEMPLATES` | `v2` switches to the second set of templates (after Meta approves them) | version 1 | No |
| `WHATSAPP_LINK` | `off` stops appending the page address to the message detail (version 1) | on | No |
| `PUSH_ENABLED` | `true` turns on web push | `false` | No |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push keys and contact (`mailto:`) | none | For push |

See [Notifications](/architecture/notifications) for how these combine with company and personal settings.

## File storage

| Name | What it does | Default | Required |
|---|---|---|---|
| `STORAGE_PROVIDER` | `s3`, `cloudinary`, or `memory` (tests only, refused in production) | none (uploads refused) | Yes, for uploads |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Any S3-compatible bucket | endpoint `https://s3.filebase.io`, region `us-east-1` | For `s3` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Cloudinary account | none | For `cloudinary` |

Files are stored private and served through short-lived signed links.

## AI assistant

| Name | What it does | Default | Required |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | Key for the Claude model. Without a key the assistant answers 503 | none | To use the assistant |
| `ASSISTANT_MODEL` | Model name | `claude-opus-5-5` (or `openai/gpt-oss-120b` on the OpenAI-compatible route) | No |
| `ASSISTANT_PROVIDER` | `openai` to use any OpenAI-compatible service | Claude | No |
| `ASSISTANT_API_KEY`, `ASSISTANT_BASE_URL` | Key and address for that service (default address is Groq's) | Groq address | For that route |
| `ASSISTANT_ONLY_COMPANIES` | Comma list of company slugs allowed to use the assistant (use while a free service that may keep prompts is configured) | all companies on the plan | No |

## Scheduled jobs and events

| Name | What it does | Default | Required |
|---|---|---|---|
| `JOBS_ENABLED` | `true` starts the scheduler on the MongoDB API | `false` on MongoDB | **Yes** for any nightly job |
| `JOBS_ONLY` | Comma list of the only jobs to schedule; replaces the built-in default list | all jobs except `webhook-retry` | No |
| `EVENT_PUMP` | `false` stops event delivery to automations and webhooks | on | No |
| `WORKER_HEALTH`, `K_SERVICE` | Make the Postgres worker process listen on `PORT` so a host can health-check it | unset | Worker only |

## Backups and the test company

| Name | What it does | Default | Required |
|---|---|---|---|
| `BACKUP_ENCRYPTION_KEY` | Separate key for backups; if unset the backup uses `BANK_ENCRYPTION_KEY` | `BANK_ENCRYPTION_KEY` | No |
| `BACKUP_DB` | Name of the database that holds backups | `<live name>_backups` | No |
| `BACKUP_KEEP_DAYS` | How many newest days of backup to keep | 14 | No |

The test company needs no environment variable of its own; it is a flagged company (see [Sandbox](/operations/sandbox)).

## Devices, maps and tracking

| Name | What it does | Default | Required |
|---|---|---|---|
| `DEVICE_PUSH_HOST`, `DEVICE_PUSH_PORT` | The plain-http address shown to HR for fingerprint and face terminals that cannot use https (pointing at the forwarder in `deploy/http-forwarder`) | unset, port 80 | Only for such terminals |
| `MAPBOX_TOKEN` | A **public** `pk.` Mapbox token for the field-tracking map, handed to signed-in users; a secret `sk.` token is refused | none | For the map |

## Integrations with outside systems

| Name | What it does | Default |
|---|---|---|
| `DIGITAX_API_KEY`, `DIGITAX_TENANT`, `DIGITAX_LIVE`, `DIGITAX_BASE_URL` | ZRA Smart Invoice through DigiTax. A test key is refused for live use unless `DIGITAX_LIVE=true`; only the company whose slug is `DIGITAX_TENANT` may use the key | live off |
| `FILING_MODE` | `sandbox` or `live` for statutory filing adapters | `sandbox` |
| `WHITEBOOKS_BASE_URL`, `WHITEBOOKS_CLIENT_ID`, `WHITEBOOKS_CLIENT_SECRET` | India tax filing adapter (placeholder, no documented endpoints) | none |
| `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET`, `QUICKBOOKS_ENV` | QuickBooks connection (`production` or sandbox) | sandbox |
| `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`, `SAGE_CLIENT_ID`, `SAGE_CLIENT_SECRET`, `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_ACCOUNTS_URL` | OAuth apps for accounting connections; `ZOHO_ACCOUNTS_URL` overrides the Zoho data-centre address | none |
| `PAIN_OUT` | Developer aid: write a generated ISO 20022 bank file to this path so it can be validated against the schema | unset |

See [External services](/integration/external-services).

## Web app (build time)

The web app is static, so its settings are fixed when it is built.

| Name | What it does | Required |
|---|---|---|
| `MARICHI_API_URL` | The API's base address including `/api/v1`, for example `https://<api-host>/api/v1`. Baked into the build; changing it needs a rebuild without cache | **Yes** |
| `VITE_API_URL` | Older fallback used by one admin screen | No |

Browser-visible variables must start with `MARICHI_` or `VITE_` (a build setting); anything else stays out of the browser. Never put a secret in either prefix.

## A minimal production set

For a payroll-only company on the MongoDB API, the smallest working set is: `NODE_ENV`, `CLIENT_URL`, `TRUST_PROXY`, `MONGO_URI`, `MONGODB_DB`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `BANK_ENCRYPTION_KEY`. Add the email group to send mail, `JOBS_ENABLED=true` for scheduled work and backups, a storage group for uploads, and the rest as features are switched on. See [Deployment](/operations/deployment).
