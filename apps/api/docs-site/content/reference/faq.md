---
title: Frequently asked questions
description: Direct answers about data, security, integration, deployment, payroll behaviour, access and support, each checked against the product.
order: 2
---

**In short.** These are the questions reviewers and customers ask most. Each answer says what the product does today, and where something is not built, it says so. Follow the links for the full explanation.

## Data

### Is every company's data kept separate?
Yes, logically. All companies share one database, and every record carries the company's id. Every query includes that id, and a record from another company answers "not found" rather than "forbidden", so its existence is not revealed. Tests sign up several companies and try to cross the line. See [Multi-tenancy](/architecture/multi-tenancy).

### Where is the data stored?
Production data is in a MongoDB Atlas cluster. Uploaded files (documents, receipts, photos) need a separate private file store (S3-compatible or Cloudinary). A deployment that has none configured runs on MongoDB alone: everything works except the upload features, which answer that file storage is not set up. The cluster region is chosen when the cluster is created, not fixed by the code. Ask for the current region if data residency matters to you. See [External services](/integration/external-services).

### Which data is encrypted, and how?
Everything travels over HTTPS, and the database host encrypts its storage. In addition, the most private values are encrypted one by one with AES-256-GCM before they reach the database: bank and mobile-money numbers, authenticator-app secrets, single sign-on secrets and face readings. The API never returns a full bank number, only the last four digits. See [Data protection](/security/data-protection).

### How are passwords stored?
As bcrypt hashes with a cost factor of 12. The original password cannot be recovered, by us or anyone else.

### Can a person see or download their own data, or ask for it to be erased?
Yes. The privacy module lets a person export a copy of their data and request erasure, and HR decides on erasure requests. A whole-company export or erase button does **not** exist. See [Limitations](/reference/limitations).

### Can deleted or changed records be recovered?
People are archived, not deleted, and can be reinstated (the login stays off until HR re-enables it). The audit log keeps old and new values. Anything beyond that comes from a database backup. Paid payslips are locked and cannot be changed.

### How is the database backed up?
Every night a job copies every collection, compresses and encrypts it with AES-256-GCM, and stores it in a separate database in the same cluster, keeping the newest 14 days. A restore script can bring back everything or one company into a database you name. Because the backup sits in the same cluster, a script also copies a day to another computer. See [Backups](/operations/backups).

## Security and access

### Who can see salaries?
Payroll admins, and each person for their own pay. HR admins never see other people's salaries, contracts or payslips, and cannot run payroll. Managers have no pay access either. See [Roles and permissions](/security/roles-and-permissions).

### Does it support multi-factor authentication?
Yes. People can turn on an authenticator-app code on the Security page. Eight one-time recovery codes are made when they do, and only their hashes are kept. After five wrong codes, further tries are blocked for 15 minutes.

### What protects against password guessing?
After 10 failed sign-ins for one email from one address, further tries are refused for 15 minutes. Sign-ups are limited per network address and per email each hour. These counters live in Redis, so if Redis is unreachable they are skipped. See [Authentication](/security/authentication).

### Can we create our own roles?
No. There is a fixed set of roles (employee, manager, HR admin, payroll admin, compliance officer, system admin, plus a restricted alumni role for former staff), a person can hold several, and an HR admin can be limited to certain departments. Custom roles are not built. See [Limitations](/reference/limitations).

### Are administrators' actions recorded?
Yes, in an audit log. New entries are sealed into a hash chain so that any later change or removal is detected, and entries older than seven years are removed. Bank details and company account values are never written into it. See [Audit log](/security/audit-log).

### How quickly is access removed when someone leaves?
Archiving a person switches off their login, revokes their refresh tokens and cuts the access token they already hold at once (a request with it is refused straight away). The same happens when their access is changed or the exit flow finishes. A webhook (`employee.archived`) lets other systems remove their own access.

### Does it support single sign-on?
Yes, through OpenID Connect, per company. Any provider that speaks it works. SAML is not available. SSO signs in only people who already exist and never creates accounts. See [SSO](/integration/sso).

## Integration

### Is there an API, and is it documented?
Yes. The key-based integration API has eight calls and a published [API reference](/integration/api-reference) in this documentation, with an OpenAPI file at `/api/v1/docs/openapi.json`. See [REST API](/integration/rest-api).

### Does it support GraphQL or gRPC?
No. REST only.

### Does it have webhooks?
Yes: 24 events, signed with HMAC-SHA256, six attempts with growing gaps, a delivery log and a manual redeliver button. See [Webhooks](/integration/webhooks).

### Can I try the API without touching real data?
Yes. A sandbox company with made-up data and its own key resets itself every night and never sends email, WhatsApp or text messages. See [Sandbox](/operations/sandbox).

### What are the API rate limits?
API keys: 120 requests per minute each. Sign-in, sign-up, the public careers page and the assistant have their own limits. See [API security](/security/api-security).

### Can an outside system archive or delete people?
Not yet. A key can add and change people, but removing one is only possible from the app with a normal login. See [Limitations](/reference/limitations).

### Does it connect to accounting systems and banks?
For accounting, yes: downloads in several layouts, a signed push to any address, and direct posting to QuickBooks Online, Xero, Zoho Books and Sage. For banks, MarichiHR generates payment files in several layouts (including ISO 20022), which a person uploads at the bank. There is no direct bank or mobile-money connection. See [Accounting export](/payroll/accounting-export) and [Payment files](/payroll/payment-methods-files).

## Deployment and operations

### Is it microservices?
No. It is a modular monolith: one API process (with the scheduled jobs and the event delivery loop inside it), one web app, one database. Modules switch on and off per company but deploy together. See [Architecture overview](/architecture/overview).

### What does it run on?
The API on Railway, the web app on Vercel, the database on MongoDB Atlas, Redis on Upstash, and, where configured, files on S3-compatible storage. A Google Cloud pipeline exists but is not deployed. See [Deployment](/operations/deployment).

### Can it run on a different database?
The code runs in two modes, MongoDB (production) and the older Postgres one. Changing mode is a deployment setting, but the modes do not have identical coverage: the MongoDB mode is the maintained one. See [Two database modes](/architecture/two-database-modes).

### How do I know it is healthy?
`GET /health` answers instantly and is public, and `GET /health/ready` checks the database and Redis and answers 503 if either is down. A status page shows 90 recent samples. See [Monitoring](/operations/monitoring).

### What happens if Redis goes down?
The API will not start without `REDIS_URL`, but once running, rate limits and failure counters give up after 1.5 seconds and carry on. Single sign-on and some one-time codes stop working, because they need it. Redis has been a real risk before: a hosted plan exceeded its request cap. See [Limitations](/reference/limitations).

## Payroll behaviour

### How many people approve a payroll run?
By default two different Payroll admins: the first approves, and a different one gives the second approval. The same person cannot do both. Above a company-set amount, a System admin who was not one of the approvers must also sign off. Payroll inputs such as bonuses must be approved by someone other than the person who added them. See [Payroll overview](/payroll/overview).

### Can a paid run be changed?
No. Disbursing locks the run and its payslips. A mistake is fixed in a later run, or with a correction run that refers to the paid one.

### How are amounts rounded?
Money is stored as numbers and rounded to cents (two decimals) when it reaches the API. See [Payslips and rounding](/payroll/payslips-rounding).

### Are Zambian tax rates built in?
PAYE, NAPSA and NHIMA are calculated from statutory tables with starter structures for Zambia, and similar starters exist for India, Kenya and Nigeria. Each table row cites its source. Some rows are marked unverified until confirmed, and the 2026 NAPSA ceiling was taken from a secondary source and still needs confirmation from NAPSA. Always check against the authority. See [Statutory tax](/payroll/statutory-tax).

### Does MarichiHR file PAYE returns?
No. Returns are filed on the authority's portal, and MarichiHR records the reference. DigiTax, the connected service, handles Smart Invoice, not PAYE.

## Support

### Who do I contact for help?
Employees raise HR requests in the built-in Helpdesk module, which HR answers. For the product itself, a support process and uptime commitment are not described in the code or this documentation: ask your Marichi contact for the terms agreed with you.

### How do I report a problem or see what changed?
The public status page shows the system's health. Release notes and a change policy are not published yet, and API version 1 is the only version. See [Integration overview](/integration/overview#versioning-and-stability-promises).
