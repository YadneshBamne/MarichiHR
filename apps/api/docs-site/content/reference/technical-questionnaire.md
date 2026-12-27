---
title: Technical questionnaire
description: The 65-question technical questionnaire answered one by one, with a fuller explanation for each answer and a link to the page that proves it.
order: 3
---

**In short.** This page answers the 65 questions of the client's technical questionnaire about architecture, multi-tenancy, APIs, the Marichi ecosystem, identity, data and encryption. The Yes or No in each row is the formal answer. The explanation beside it says exactly what is and is not covered, and links to the documentation page with the detail. The answers describe the product as it is today, checked against the code on 27 December 2026.

**Score.** 57 Yes and 8 No. The No answers are: microservices (1), independent module deployment (2), an API gateway (4), domain-driven design (6), per-company export and restore (15), a CRM connector (37), a link to an external event bus (41) and custom roles (48). Where a Yes comes with a limit, the explanation states it. The full list of gaps is on [Limitations](/reference/limitations).

> **Note:** a *Yes* means the capability is built and works. It does not mean every possible variant is covered. Read the explanation for the boundary.

## 1. Architecture and modularity

| # | Question | Answer | Explanation |
|---|---|---|---|
| 1 | Is the application microservices-based? | No | MarichiHR is a modular monolith: one API process, with the scheduled jobs and event delivery inside it, plus a separate web app and one database. The code is organised into business modules, but they are not separate services. See [Architecture overview](/architecture/overview). |
| 2 | Can modules be deployed independently? | No | Modules switch on and off for each company, but the whole API is built and deployed as one unit. Turning a module off hides it and refuses its routes for that company. It does not remove it from the running program. See [Plans and apps](/architecture/plans-and-apps). |
| 3 | Does it support asynchronous communication? | Yes | Every important change is recorded as a domain event, which a delivery loop hands to notification handlers, automation rules and signed webhooks. Scheduled jobs run on a timetable, and failed webhooks are retried up to six times. See [Events and jobs](/architecture/events-and-jobs) and [Webhooks](/integration/webhooks). |
| 4 | Does it have an API gateway? | No | There is no separate gateway product. Authentication, role checks and rate limits run inside the API, and the hosting platform provides the public edge and encryption in transit. See [API security](/security/api-security). |
| 5 | Is business logic separated from UI and database layers? | Yes | The React web app is a separate program that only talks to the API. Inside the API each module has routes, validation schemas, services and data access, and the web app contains no business rules that the server does not enforce. See [Repository layout](/architecture/repository-layout) and [Frontend](/architecture/frontend). |
| 6 | Does it follow domain-driven design? | No | Code is grouped by business area, such as leave, payroll and exits, but the formal method with aggregates and bounded contexts is not followed. The grouping gives most of the practical benefit. See [Architecture overview](/architecture/overview). |
| 7 | Can HRMS modules operate independently? | Yes | Each installable app (payroll, leave, attendance, expenses, exits) can be used without the others. Payroll uses leave and attendance data when those apps are on, and works without them. See [Plans and apps](/architecture/plans-and-apps). |

## 2. Multi-tenancy

| # | Question | Answer | Explanation |
|---|---|---|---|
| 8 | Is the application multi-tenant? | Yes | Many companies, called tenants, share one running system. Anyone can sign up, and a company, its roles and its defaults are created in one step. See [Multi-tenancy](/architecture/multi-tenancy). |
| 9 | Is tenant data isolated? | Yes | The isolation is logical: one database, with every record carrying the company's id and every query filtered by it. There is no separate database per company. See [Multi-tenancy](/architecture/multi-tenancy). |
| 10 | Are cross-tenant data leakage controls implemented? | Yes | Services load records scoped to the caller's company first and answer "not found" for anything else, so existence is not leaked. Tests sign up several companies and attempt cross-company reads and writes. See [Multi-tenancy](/architecture/multi-tenancy) and [Testing](/operations/testing). |
| 11 | Does it support multiple companies, branches and departments? | Yes | A workspace can hold several legal entities, work locations (branches) and a tree of departments. The multi-company feature is part of the Enterprise plan. See [Employees](/modules/employees). |
| 12 | Can tenants configure independent policies? | Yes | Leave types and rules, attendance policies, approval chains, working week, payroll settings and tax tables are all configured per company. One company's settings never affect another. See [Leave](/modules/leave) and [Payroll overview](/payroll/overview). |
| 13 | Can features be enabled or disabled per tenant? | Yes | A company has a plan (Payroll only, Starter, Growth or Enterprise) plus optional add-ons, and the installable apps can be turned on and off. The API refuses routes of a feature the company lacks with a clear message. See [Plans and apps](/architecture/plans-and-apps). |
| 14 | Can tenants be onboarded through APIs? | Yes | Public sign-up and onboarding endpoints create a company, its owner and defaults. Changing a company's plan is deliberately an operator-only action, not available to the company itself. See [Plans and apps](/architecture/plans-and-apps). |
| 15 | Can tenant data be exported, restored and deleted independently? | No | One person's data can be exported or erased, and reports can be downloaded, but there is no single action to export or delete a whole company. The restore script can bring back one company from a backup, but it is an operator tool, not a customer feature. See [Backups](/operations/backups) and [Limitations](/reference/limitations). |
| 16 | Does it support multiple currencies, languages, countries and time zones? | Yes | Each company sets its currency, country and time zone, and payroll has starter structures for Zambia, India, Kenya and Nigeria. The interface is available in English and Hindi, with a draft Bemba dictionary. See [Statutory tax](/payroll/statutory-tax) and [Frontend](/architecture/frontend). |

## 3. APIs and integration

| # | Question | Answer | Explanation |
|---|---|---|---|
| 17 | Is the application API-first? | Yes | The web app is just a client of the API and has no private route to the data. Anything the app does can be done by a program with a login. See [Architecture overview](/architecture/overview). |
| 18 | Are all major functionalities accessible through APIs? | Yes | Every screen is backed by an endpoint. The API-key API is a smaller, stable subset of eight calls (people, departments, leave, attendance, clock-ins). See [REST API](/integration/rest-api). |
| 19 | Does it support REST, GraphQL or gRPC? | Yes | REST with JSON is offered. GraphQL and gRPC are not. The answer is Yes because REST is supported; the other two styles are not part of the product. See [Integration overview](/integration/overview). |
| 20 | Is Swagger/OpenAPI documentation available? | Yes | An OpenAPI 3.1 file is served at `/api/v1/docs/openapi.json` and a readable [API reference](/integration/api-reference) is part of this documentation, with no key needed. A self-check fails if a route is added without updating the OpenAPI file. See [REST API](/integration/rest-api). |
| 21 | Does it support webhooks? | Yes | Companies register addresses and choose from 24 events. Each delivery is signed with HMAC-SHA256 and retried up to six times with growing gaps. See [Webhooks](/integration/webhooks). |
| 22 | Are APIs authenticated and authorized? | Yes | People use short-lived tokens with role checks on each route, and outside systems use API keys that carry scopes. A key can see only its own company. See [Authentication](/security/authentication) and [API security](/security/api-security). |
| 23 | Does it support API versioning and backward compatibility? | Yes | All paths start with `/api/v1`. Only version 1 exists so far, and the intention is to keep it compatible by adding rather than changing. See [Integration overview](/integration/overview#versioning-and-stability-promises). |
| 24 | Is API rate limiting implemented? | Yes | Sign-in, sign-up, API keys (120 a minute each), the public careers page and the assistant are limited. The limits are counted in Redis, which has been over its plan limit before and is a known risk, since a limit is skipped when Redis does not answer. See [API security](/security/api-security) and [Limitations](/reference/limitations). |
| 25 | Is a sandbox environment available? | Yes | A test company with made-up people has its own API key and resets every night at 21:00 UTC. It never sends email, WhatsApp or text messages. See [Sandbox](/operations/sandbox). |
| 26 | Does it support automated retries and duplicate prevention? | Yes | Webhooks retry six times, stuck events are re-claimed after five minutes, and event handlers are written to be safe to repeat. Accounting pushes carry an idempotency key, and clock-ins and job applications have unique keys so a repeat is ignored. See [Events and jobs](/architecture/events-and-jobs). |
| 27 | Can employees be created, updated and deactivated through APIs? | Yes | With a normal login, all three work. With an API key an outside system can add and change people, but removing a person from outside is not added yet. See [REST API](/integration/rest-api) and [Limitations](/reference/limitations). |
| 28 | Can the communication service be replaced with Marichi Talks? | Yes | WhatsApp notifications can already go through Marichi Talks by a setting. Email would need a small adapter because Talks has no email route in the code today. See [Marichi ecosystem](/integration/marichi-ecosystem). |
| 29 | Does it support external payment, accounting and reporting integrations? | Yes | Payroll can be exported as bank files and accounting journals, pushed to QuickBooks, Xero, Zoho Books and Sage, or sent as a signed request to any address. A direct link to mobile-money services is not built. See [Accounting export](/payroll/accounting-export) and [Payment files](/payroll/payment-methods-files). |
| 30 | Does it support bulk data import and export through APIs? | Yes | CSV imports exist for people, leave balances, bank details and contracts, and many screens export CSV. The import endpoints are app endpoints used with a login, not part of the key-based API. See [Employees](/modules/employees) and [Reports](/modules/reports). |

## 4. Marichi ecosystem

| # | Question | Answer | Explanation |
|---|---|---|---|
| 31 | Can HRMS operate independently within the Marichi ecosystem? | Yes | MarichiHR is complete on its own and calls no other Marichi service in normal use. See [Marichi ecosystem](/integration/marichi-ecosystem). |
| 32 | Does it support centralized authentication? | Yes | Through standard OpenID Connect single sign-on, a company can point MarichiHR at one central login service, which the company or Marichi can run. No Marichi central service has yet been connected to it, so this is ready but unproven end to end. See [SSO](/integration/sso). |
| 33 | Can a common employee ID be used across Marichi products? | Yes | Each person has a permanent internal id and an employee code, both readable through the API and in event data. Other products can store them as the shared key. See [Marichi ecosystem](/integration/marichi-ecosystem). |
| 34 | Can employee onboarding trigger account creation across applications? | Yes | An `employee.created` webhook is sent when someone is added, and the other product creates its account on receiving it. MarichiHR does not create accounts inside other products by itself. See [Webhooks](/integration/webhooks). |
| 35 | Can employee termination revoke access across applications? | Yes | Archiving a person ends their MarichiHR login and sessions, and an `employee.archived` webhook lets other products cut access too. The other product must act on the event. See [Webhooks](/integration/webhooks). |
| 36 | Can attendance data be consumed from Marichi Pulse? | Yes | Clock-ins from any outside system are accepted by the punches call. A link specific to Pulse still needs Pulse's technical documents and has not been built. See [REST API](/integration/rest-api#send-clock-ins-post-punches) and [Marichi ecosystem](/integration/marichi-ecosystem). |
| 37 | Can CRM sales data be used for payroll and incentives? | No | Payroll inputs and incentive schemes can accept figures today by manual entry or CSV import, so the receiving side is ready. There is no connector that fetches data from a CRM. See [Expenses and incentives](/payroll/expenses-incentives). |
| 38 | Can HR notifications be sent through Marichi Talks? | Yes | Through WhatsApp: ten approved message templates cover every notification type, sent by setting `WHATSAPP_PROVIDER` to Marichi Talks. See [Notifications](/architecture/notifications). |
| 39 | Can HRMS integrate with an external BI platform? | Yes | A report builder, spreadsheet downloads and the read-only API give BI tools the data. There is no ready-made connector for a named reporting product. See [Reports](/modules/reports) and [REST API](/integration/rest-api). |
| 40 | Can the frontend be replaced without changing the backend? | Yes | The web app only uses the public API, so another front end can be built against the same endpoints. See [Frontend](/architecture/frontend). |
| 41 | Does it support integration with an external event bus? | No | MarichiHR sends signed webhooks but has no direct link to message-bus products such as Kafka. A small relay could receive webhooks and publish to a bus. See [Limitations](/reference/limitations). |
| 42 | Can individual components be replaced independently? | Yes | File storage (S3-compatible or Cloudinary), email (SMTP, Mandrill, Resend), WhatsApp (Meta or Talks), SMS and tax filing are separate adapters chosen by settings. See [External services](/integration/external-services). |

## 5. Identity and access

| # | Question | Answer | Explanation |
|---|---|---|---|
| 43 | Does it support Single Sign-On (SSO)? | Yes | OpenID Connect, configured per company by a System admin, with PKCE, a nonce and signature checking. It is part of the Enterprise plan or an add-on. See [SSO](/integration/sso). |
| 44 | Does it support OAuth 2.0, OIDC or SAML? | Yes | OpenID Connect, which is built on OAuth 2.0. Google sign-in is built but switched off, and SAML is not available. See [SSO](/integration/sso). |
| 45 | Does it support external identity providers? | Yes | Any provider that publishes a standard OpenID Connect discovery document, such as Microsoft Entra ID, Okta, Google Workspace or Keycloak. See [SSO](/integration/sso). |
| 46 | Does it support Role-Based Access Control (RBAC)? | Yes | Roles carry permissions that every route checks, and a person can hold several roles. Self-service rules apply on top, such as seeing only your own payslip. See [Roles and permissions](/security/roles-and-permissions). |
| 47 | Does it support granular permissions? | Yes | Permissions are checked per action and mapped to roles, and HR business partners can be limited to chosen departments. Pay data has its own stricter rules than the rest. See [Roles and permissions](/security/roles-and-permissions). |
| 48 | Can custom user roles be created? | No | The roles are a fixed set (employee, manager, HR admin, payroll admin, compliance officer, system admin). People can hold several, but a company cannot define its own. See [Limitations](/reference/limitations). |
| 49 | Does it support Multi-Factor Authentication (MFA)? | Yes | Authenticator-app (TOTP) codes with eight single-use recovery codes, and an option for a company to require it. Wrong codes are rate-limited to five tries then a 15-minute pause. See [Authentication](/security/authentication). |
| 50 | Are tokens and sessions securely managed? | Yes | Access tokens last about 15 minutes, refresh tokens 30 days, and refresh tokens are stored as revocable records. Access can be revoked immediately when roles, passwords or login status change. See [Authentication](/security/authentication). |
| 51 | Can access to sensitive employee and salary data be restricted? | Yes | Pay is visible only to Payroll admins and to the person themselves. HR admins never see salaries, contracts or payslips, and bank numbers are never returned in full. See [Roles and permissions](/security/roles-and-permissions). |
| 52 | Are administrative activities logged? | Yes | An audit log records who changed what. Entries are sealed in a hash chain so tampering is detected, and entries are kept seven years. See [Audit log](/security/audit-log). |

## 6. Data and database

| # | Question | Answer | Explanation |
|---|---|---|---|
| 53 | Is the database schema and ER diagram available? | Yes | A diagram of every table and column is available as a PDF, and the data model is described on its own page. See [Data model](/architecture/data-model). |
| 54 | Are database migrations version-controlled? | Yes | All schema and model definitions are in version control. On the older Postgres database each change is a numbered migration, and on MongoDB collections and indexes are created by the code at start-up. See [Two database modes](/architecture/two-database-modes). |
| 55 | Is data consistency maintained across services? | Yes | Changes that must go together run in database transactions, and cross-module effects go through recorded events whose handlers are safe to repeat. See [Events and jobs](/architecture/events-and-jobs). |
| 56 | Are database indexing and query optimization implemented? | Yes | Indexes are created at start-up for every collection, including unique keys that also prevent duplicates. There is no formal query-tuning report. See [Data model](/architecture/data-model). |
| 57 | Does it safely handle concurrent transactions? | Yes | Critical updates are atomic, unique indexes prevent duplicates, and operations such as claiming an event or finishing a payroll run use conditional updates so two workers cannot both win. See [Events and jobs](/architecture/events-and-jobs). |
| 58 | Are historical employee and payroll records maintained? | Yes | Paid payslips are locked, contracts and position changes keep history, and the audit log keeps older values. See [Payslips and rounding](/payroll/payslips-rounding). |
| 59 | Can deleted or modified records be recovered? | Yes | People are archived and can be reinstated, the audit log keeps old values, and a database backup can restore anything else. See [Backups](/operations/backups). |
| 60 | Are employee documents securely stored? | Yes | Documents sit in private object storage and are served by signed links that expire. File types and sizes are checked on upload. See [Data protection](/security/data-protection). |
| 61 | Can the database be migrated independently? | Yes | The database is chosen by a connection string and a mode setting. The code runs on MongoDB Atlas (production) or Postgres, though the MongoDB mode is the maintained one. See [Two database modes](/architecture/two-database-modes). |
| 62 | Does it support automated backups and restoration? | Yes | A nightly job makes an encrypted backup held for 14 days, with a tested restore of everything or one company, and a script to copy a day to another computer. The backup sits in the same cluster, so the off-site copy matters. See [Backups](/operations/backups). |

## 7. Encryption and passwords

| # | Question | Answer | Explanation |
|---|---|---|---|
| 63 | Does it support field-level encryption? | Yes | The most private values are encrypted one by one with AES-256-GCM: bank and mobile-money numbers, authenticator secrets, single sign-on secrets and face readings. See [Data protection](/security/data-protection). |
| 64 | Is data encrypted at rest and in transit? | Yes | Traffic uses HTTPS, and the database and storage hosts encrypt data at rest. On top of that the most private fields have their own encryption. See [Data protection](/security/data-protection). |
| 65 | Are passwords securely hashed? | Yes | Passwords are stored as bcrypt hashes (cost 12), never in a form that can be reversed. See [Authentication](/security/authentication). |

## Points to confirm before relying on an answer

- **Answer 24** depends on Redis being healthy. At the last check the hosted Redis plan had exceeded its request cap, which must be fixed for rate limits to work reliably.
- **Answers 20, 25 and 62** (guide, sandbox, backups) are true once the latest version is deployed to the live host.
- **Answer 62.** The backup lives inside the same database cluster. Copy a day to another computer now and then, using the download script.
- **Answers 32, 34, 35 and 36** describe what MarichiHR provides. They need the other products to listen to events or send data before an end-to-end flow exists.
