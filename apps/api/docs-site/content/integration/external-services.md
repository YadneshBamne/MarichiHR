---
title: External services
description: Every outside service MarichiHR uses or is prepared for: what it is for, how it connects, which settings control it, and what happens when it is down.
order: 7
---

**In short.** MarichiHR leans on a handful of outside services: a database host, a Redis host, file storage, an email sender, a WhatsApp route and two hosting platforms. Others are optional per company, such as accounting systems, text messages, maps and the AI assistant. Each one is configured by settings (environment variables on the server, or company settings on screen), never by changing code. This page lists them, and says what breaks if one goes down.

For the names of every setting, see [Configuration](/operations/configuration). Settings that hold secrets are described here by name and meaning only.

## Summary

| Service | Purpose | Required? | If it is down |
|---|---|---|---|
| MongoDB Atlas | The database | **Yes** | Nothing works. Readiness check answers 503 |
| Redis (Upstash) | Rate limits, one-time codes, short caches | **Yes to start** | Sign-in and most work continue with limits skipped. SSO and some codes fail |
| File storage (S3-compatible) | Documents, photos, receipts | Needed for uploads | Uploads and downloads of files fail. Everything else works |
| Mandrill (email) | Notification and welcome emails | Optional but expected | Emails fail and are recorded. In-app notifications continue |
| Marichi Talks / Meta (WhatsApp) | WhatsApp notifications | Optional | WhatsApp messages fail and are recorded. Email and in-app continue |
| SMS provider | Text messages | Optional per company | SMS fails and is recorded |
| Accounting systems | Post payroll journals | Optional per company | The push fails and can be retried. Downloads still work |
| DigiTax (ZRA Smart Invoice) | Send expense purchases to the tax authority | Optional, one company | Sending fails and shows an error. Claims are unaffected |
| Biometric terminals | Clock-ins | Optional | Terminals keep punches and resend. See below |
| Mapbox | Maps for field tracking | Optional | The map shows "not set up"; the last position text remains |
| AI model provider | The assistant | Optional | The assistant answers `503`. The rest is unaffected |
| Railway and Vercel | Hosting | **Yes** | The product is unreachable |
| Google Cloud | Prepared alternative hosting | No | Not in use |

## MongoDB Atlas (database)

The production database is MongoDB Atlas, reached by a connection string (`MONGO_URI`) and a database name (`MONGODB_DB`). Every record carries its company id. If the database is unreachable, the API starts failing requests. `GET /health/ready` checks the database and Redis and answers 503 when either is down, while `GET /health` is a cheap liveness check that always answers. Nightly encrypted backups are kept in a second database in the same cluster. That protects against mistakes, but not against losing the whole cluster, so a script copies a day's backup to another computer. See [Backups](/operations/backups) and [Two database modes](/architecture/two-database-modes).

## Redis (Upstash)

Redis is a fast key-value store, hosted by Upstash and reached with `REDIS_URL`. In the MongoDB API it is used for sign-in rate limits and failure counters, the API-key rate limit, one-time codes for single sign-on and Google sign-in, careers page limits, the assistant's message limit, and the health check. The code starts only if `REDIS_URL` is set. For non-essential uses, a helper (`soft`) gives up after 1.5 seconds and carries on, so rate limits are skipped rather than blocking users. Single sign-on has no such fallback, because it cannot work without its stored state. Upstash has a request cap on some plans, and a database that exceeds it stops answering. This has happened before, so Redis is a known operational risk: see [Limitations](/reference/limitations) and [Monitoring](/operations/monitoring).

## File storage

Documents, photos, receipts and signed letters are stored outside the database, in a private S3-compatible bucket (Filebase in production). The provider is chosen by `STORAGE_PROVIDER`: `s3`, `cloudinary` or a memory store that is refused in production. The S3 settings are an endpoint, region, bucket name and an access key pair. Files are never public: the app hands out signed links that expire. A storage check script verifies the settings. If storage is unreachable, only file features fail. See [Data protection](/security/data-protection).

## Email: Mandrill

Email is sent through Mandrill, the transactional email service, over SMTP (`EMAIL_TRANSPORT=smtp`, host, port, user and password, plus a sender address and name). Three other transports exist: Mandrill's HTTP API (`mandrill`), Resend (`resend`), and a `log` transport that only prints, which is used in local development and tests so nobody is emailed by accident. Emails are HTML with an "Open in MarichiHR" button. The company's domain must have SPF, DKIM and DMARC records for Mandrill to deliver well. These were checked in place at the last audit. SMTP calls give up after 10 to 20 seconds when the connection is blocked, so a stuck mail server cannot hold up other notifications. Addresses that cannot receive mail, such as the sandbox's made-up ones, are not emailed.

If email fails, the in-app notification is still stored, and the failed delivery is recorded. Which channels a notification uses is controlled by `NOTIFY_CHANNELS`, company notification settings and each person's preferences. See [Notifications](/architecture/notifications).

## WhatsApp: Marichi Talks or Meta

Messages use pre-approved templates and go either through Marichi Talks (`WHATSAPP_PROVIDER=marichitalks`, key `MARICHITALKS_API_KEY`) or directly through Meta's Cloud API (token and phone-number id). See [Marichi ecosystem](/integration/marichi-ecosystem). A person must have a mobile number and consent. Failure is recorded and does not stop other channels. A per-company monthly cap protects the budget.

## Text messages (SMS)

Each company can connect its own SMS provider under Settings, then Connections: **Africa's Talking** or **Twilio**, with that provider's keys typed in and stored encrypted. SMS is meant for people without WhatsApp or a smartphone, and carries only a short headline and a link. If the provider fails, the failure is recorded.

## Accounting systems and files

Payroll can leave MarichiHR as a journal in four ways: a download in CSV, JSON, XML, QuickBooks, Xero or Tally layout; a **signed push** to an address the company chooses (same signing as webhooks, with an idempotency key equal to the journal reference so a repeat cannot double-post); or a direct push to **QuickBooks Online, Xero, Zoho Books or Sage Accounting** once the company has connected them. The direct connectors use OAuth: the company signs in at the vendor, the tokens are stored encrypted, and renewed tokens are saved. The platform operator needs one app registered per vendor (`QUICKBOOKS_CLIENT_ID` and secret, and the same for Xero, Zoho and Sage). If the vendor is down, the push fails with a message and can be repeated. The journal must balance or MarichiHR refuses to produce it. See [Accounting export](/payroll/accounting-export).

## Bank files

Bank files are generated, not sent. Payroll produces a file in the company's chosen layout (delimited, fixed-width or ISO 20022 XML) and a person uploads it at the bank. There is no connection to a bank, so a bank outage does not affect MarichiHR. See [Payment files](/payroll/payment-methods-files).

## DigiTax (ZRA Smart Invoice)

DigiTax is the service that sends invoices and purchases to the Zambia Revenue Authority's Smart Invoice system. MarichiHR uses it for **expense purchases only**, and it was built strictly from DigiTax's published documentation. It does not handle PAYE or payroll returns, because DigiTax has no such endpoint. The key decides whether the business is a test or a live one. Today a single key serves a single company (`DIGITAX_TENANT`), a key that is not a test key is refused unless `DIGITAX_LIVE=true`, and testing has been done only against the test business. A per-company key screen is not built. If DigiTax is down, sending a claim fails with an error, and the claim itself is unaffected. This code has been tested on the older database mode and runs through the shared data layer on MongoDB, but it has not been separately re-tested there.

## Biometric terminals

Fingerprint, face and card terminals push punches to MarichiHR. ZKTeco and eSSL terminals use the common "ADMS" push to `/iclock/...`, and Hikvision face terminals post events to `/hik/<serial>/<token>`. Only terminals that HR has registered, for a company with the feature, are answered. Many terminals cannot use https, while the hosting platform answers only https. A small forwarder (`deploy/http-forwarder`) accepts plain http on a cheap always-on machine and passes the call on over https, and two settings (`DEVICE_PUSH_HOST`, `DEVICE_PUSH_PORT`) tell HR which address to enter. Terminals hold their punches and retry when the server is unreachable, so a short outage loses nothing. Real-terminal testing is still outstanding: the suite uses a simulated terminal. See [Time devices](/modules/time-devices).

## Mapbox (maps)

Field tracking shows routes on a Mapbox map. The server hands signed-in users a **public** Mapbox token (`MAPBOX_TOKEN`, which must start `pk.`; a secret `sk.` token is refused), and the browser loads the map and asks Mapbox to snap the route to roads. No token means no map, only the last-position text. Mapbox sees the coordinates in those requests, which is one more reason the tracking feature is an add-on that a company must buy, switch on, and use only for the people HR names.

## AI model providers (the assistant)

The assistant is optional. It runs a tool loop with a model: Anthropic's Claude by default (`ANTHROPIC_API_KEY`, model from `ASSISTANT_MODEL`), or any OpenAI-compatible service (`ASSISTANT_PROVIDER=openai`, plus key, base address and model). It acts as the signed-in person and never writes data on its own. Without a key it answers 503. A free-tier provider may keep what is sent, so a setting can limit it to chosen companies. See [Assistant](/modules/assistant).

## Hosting: Railway and Vercel

The API runs on Railway from a Dockerfile (`deploy/railway/api-mongo.json`), started as `node dist/server.mongo.js` with a health check on `/health`. The web app runs on Vercel, built with the API address as a build setting (`MARICHI_API_URL`). Changing that address needs a rebuild. If Railway is down the web app loads but cannot reach data. See [Deployment](/operations/deployment).

## Google Cloud (prepared, not in use)

A complete pipeline exists for running on Google Cloud Run, with managed Redis and database services, Workload Identity Federation for login (no key files), and secrets in Secret Manager. It builds and is checked by CI but has **not been deployed**. A Marichi team member would create the cloud resources first. Moving would be a change of settings, not code.

## Other optional switches

- **Google sign-in** is built but off (`GOOGLE_SIGNIN_ENABLED`).
- **Browser push notifications** are built but off (`PUSH_ENABLED`, with VAPID keys).
- **Statutory filing** (PAYE and similar returns) is "manual" in production: it is filed on the authority's portal, and the reference is recorded in MarichiHR.
- **PDF engine.** Payslips use headless Chromium, installed in the Docker image. If it cannot start, payslip PDFs answer 503 with the reason.
