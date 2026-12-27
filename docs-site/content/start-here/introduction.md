---
title: Introduction
description: What MarichiHR is, who it is for, what is in the product, how it runs in production and how this documentation is organised.
order: 1
---

**In short.** MarichiHR is an HR and payroll system sold as a self-serve service: any company can sign up, switch on the parts it needs (people records, leave, attendance, payroll, expenses and more) and run its staff administration from a browser. Many companies share one running system, but each company only ever sees its own data. This documentation explains how the whole system is built and how it behaves, so a technical reviewer can judge it and a non-technical reader can follow it.

## What MarichiHR is

MarichiHR keeps the records an employer needs about its people, and does the monthly work that depends on them. It stores who works for the company, under what contract and on what pay. It records when they are at work and when they are away. It calculates pay, taxes and deductions, and produces payslips and the files a bank or an accounting system expects.

It was built first for companies in Zambia (kwacha, PAYE, NAPSA, NHIMA) and also has starter rules for India, Kenya and Nigeria. Company time zones, currencies and languages are set per company; the interface is available in English, Hindi and a draft Bemba translation.

## Who it is for

- **Small and mid-sized employers** who want one place for people, time off, attendance and payroll, without running servers. A company signs itself up at the public sign-up page and is guided through a short setup.
- **Payroll teams**, who get formula-based salary rules, statutory tax tables, a two-person approval of every pay run, payslip PDFs and bank files.
- **HR teams**, who get the employee record, approvals, recruitment, performance, a helpdesk and workplace tools. HR does not see other people's pay (see [Roles and permissions](/security/roles-and-permissions)).
- **Managers and employees**, who use self-service: apply for leave, clock in, claim expenses, read a payslip, raise a question.
- **Integration engineers and IT reviewers**, who need an API, signed webhooks, single sign-on and clear answers about data isolation and deployment. See [Integration overview](/integration/overview).

## What is in the product

Companies install only the **apps** they need. Five of the groups below are installable apps (leave, attendance, payroll with tax, expenses and exits); the rest are included according to the company's **plan**. See [Plans and apps](/architecture/plans-and-apps).

| Area | What it does | Read more |
|---|---|---|
| Dashboard and approvals | A role-shaped home page with rearrangeable cards, and one inbox for everything waiting for your decision | [Dashboard and approvals](/modules/dashboard-and-approvals) |
| Employees | Directory, full employee record, documents, org chart, bank and mobile-money details, login access | [Employees](/modules/employees) |
| Leave | Leave types, accrual, balances, requests, approval chains, year-end | [Leave](/modules/leave) |
| Attendance | Clock-in, shifts and rosters, corrections, overtime, face and location proof, GPS tracking | [Attendance](/modules/attendance) |
| Time devices | Biometric terminals that push punches straight into attendance | [Time devices](/modules/time-devices) |
| Timesheets | Hours by project and task, with approval | [Timesheets](/modules/timesheets) |
| Confirmation | Probation reviews and confirmation letters | [Confirmation](/modules/confirmation) |
| Recruitment | Openings, candidates, interviews, offers and a public careers page | [Recruitment](/modules/recruitment) |
| Performance | Goals, appraisal cycles, 360 feedback, calibration | [Performance](/modules/performance) |
| Workplace | Announcements, policies, grievances, community forums, holidays | [Workplace](/modules/workplace) |
| Helpdesk | Employees raise HR questions as tickets with owners and response targets | [Helpdesk](/modules/helpdesk) |
| Exits | Resignation, clearance and full-and-final settlement | [Exits](/modules/exits) |
| Alumni | Restricted access for former employees | [Alumni](/modules/alumni) |
| Reports | Ready reports, a report builder and the audit log | [Reports](/modules/reports) |
| Assistant | An AI assistant that answers questions within the signed-in person's own permissions | [Assistant](/modules/assistant) |
| Payroll | Cycles, salary rules, statutory tax, payslips, bank files, accounting export | [Payroll overview](/payroll/overview) |
| Expenses and incentives | Claims, per diem, bonuses and awards paid through payroll | [Expenses and incentives](/payroll/expenses-incentives) |
| Integration | REST API, webhooks, automation rules, single sign-on, outside services | [Integration overview](/integration/overview) |

## How it runs in production

The live system uses the MongoDB version of the API. The web application is a React single-page app hosted on Vercel. It talks over HTTPS to a Node.js (Express) API running as a container on Railway. The API stores its data in MongoDB Atlas and uses a small hosted Redis instance only for rate limiting and short counters. Files (documents, receipts, photos) go to private S3-compatible object storage and are served through short-lived signed links. Email goes out over SMTP, WhatsApp messages go through approved templates, and the assistant uses the Anthropic API. Background jobs and the event pump run inside the API process; there is no separate worker on the MongoDB version. The details are in [Architecture overview](/architecture/overview) and [Deployment](/operations/deployment).

> **Note:** The repository also contains an older API flavour that runs on PostgreSQL with Prisma. It explains why the code is laid out as it is, and it still builds, but it is not the production system. See [Two database modes](/architecture/two-database-modes).

## Ten key facts

Each of these is checked against the code. The linked page explains how.

1. **Multi-company by design.** One deployment serves many companies. Every record carries the company id and every query filters on it; asking for another company's record answers "not found". See [Multi-tenancy](/architecture/multi-tenancy).
2. **Self-serve sign-up.** A company creates itself with one sign-up request that creates the company, its default roles, leave types, expense categories, a calendar and the first administrator, then runs a short setup wizard.
3. **Apps are installed per company.** Leave, attendance, payroll, expenses and exits are switched on or off for each company; the API answers `403 MODULE_DISABLED` for an app that is not installed. Plans and add-ons decide which features a company may switch on ([Plans and apps](/architecture/plans-and-apps)).
4. **Two people approve every pay run.** By default a run needs a first approval and a second approval from a *different* Payroll admin; when a run's total net pay is above a threshold the company sets, a third person who was not one of the two approvers must also sign off. A company can choose single approval, and the default is two ([Payroll overview](/payroll/overview)).
5. **HR cannot see pay.** Salaries, contracts and payslips belong to Payroll admins and to the employee themselves. The HR role has no access to other people's pay.
6. **Bank details are encrypted field by field.** Bank and mobile-money numbers are encrypted with AES-256-GCM before they are stored, the API never returns the full number (only the last four digits), and a bank detail change must be checked by a second person ([Data protection](/security/data-protection)).
7. **The audit log is tamper-evident.** Entries are sealed into a hash chain, so editing or removing one breaks the chain; entries are kept for seven years ([Audit log](/security/audit-log)).
8. **Everything the web app does is an API.** The React app has no private channel to the data. Outside systems can use API keys with scopes (120 requests a minute per key) and receive HMAC-signed webhooks with retries ([REST API](/integration/rest-api), [Webhooks](/integration/webhooks)).
9. **Money is kept honest.** Payslips are produced by sandboxed formulas, rounded to cents (or whole units, as the company chooses), and a disbursed run becomes immutable ([Payslips and rounding](/payroll/payslips-rounding)).
10. **Nightly encrypted backups and a self-resetting sandbox.** The database is backed up every night in encrypted form with a tested restore, and a made-up test company resets itself every night and never contacts anyone ([Backups](/operations/backups), [Sandbox](/operations/sandbox)).

## How this documentation is organised

| Section | What you will find |
|---|---|
| **Start here** | This page. |
| **Architecture** | How the system is built: [overview](/architecture/overview), [technology stack](/architecture/technology-stack), [repository layout](/architecture/repository-layout), [the two database modes](/architecture/two-database-modes), [data model](/architecture/data-model), [multi-tenancy](/architecture/multi-tenancy), [plans and apps](/architecture/plans-and-apps), [events and jobs](/architecture/events-and-jobs), [notifications](/architecture/notifications) and the [web app](/architecture/frontend). |
| **Security** | [Overview](/security/overview), [authentication](/security/authentication), [roles and permissions](/security/roles-and-permissions), [data protection](/security/data-protection), [audit log](/security/audit-log) and [API security](/security/api-security). |
| **HR modules** | One page per module, from [dashboard and approvals](/modules/dashboard-and-approvals) to the [assistant](/modules/assistant). |
| **Payroll and money** | [Overview](/payroll/overview), [salary rules](/payroll/salary-rules), [statutory tax](/payroll/statutory-tax), [payslips and rounding](/payroll/payslips-rounding), [payment methods and files](/payroll/payment-methods-files), [accounting export](/payroll/accounting-export) and [expenses and incentives](/payroll/expenses-incentives). |
| **Integration and API** | [Overview](/integration/overview), [REST API](/integration/rest-api), [webhooks](/integration/webhooks), [automation](/integration/automation), [single sign-on](/integration/sso), [the Marichi ecosystem](/integration/marichi-ecosystem) and [outside services](/integration/external-services). |
| **Operations** | [Deployment](/operations/deployment), [configuration](/operations/configuration), [backups](/operations/backups), [sandbox](/operations/sandbox), [monitoring](/operations/monitoring) and [testing](/operations/testing). |
| **Reference** | [Glossary](/reference/glossary), [FAQ](/reference/faq), the [technical questionnaire](/reference/technical-questionnaire) answers and a plain list of [limitations](/reference/limitations). |

If you only have ten minutes, read this page, the [architecture overview](/architecture/overview) and the [limitations](/reference/limitations) page. If you are answering a questionnaire, go straight to the [technical questionnaire](/reference/technical-questionnaire).

## What this documentation promises

It describes the product as it is today. Where something is planned but not built, the page says so in a **Not built yet** note. Where a number or behaviour has a limit, the page says that too. Secrets, customer names and personal data never appear here: environment variables are named but never shown with values, and examples use placeholders such as `<company-id>`.
