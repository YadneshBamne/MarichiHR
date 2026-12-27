---
title: Glossary
description: Plain-English definitions of the technical, HR, payroll and Zambian tax terms used across this documentation, in alphabetical order.
order: 1
---

**In short.** This page explains the words you will meet in the rest of the documentation. Each entry is short and uses everyday language. Where a term has its own page, the entry links to it.

## A

**Access token.** A short-lived digital pass (valid about 15 minutes by default) that proves a person is signed in. The app sends it with every request. When it runs out, a longer-lived refresh token gets a new one. See [Authentication](/security/authentication).

**Accrual.** The way leave builds up over time, for example 1.75 days a month. MarichiHR runs a monthly accrual job and can pro-rate for people who joined part-way through the year. See [Leave](/modules/leave).

**Add-on.** A feature bought on top of a plan, such as biometric terminals or GPS tracking. See [Plans and apps](/architecture/plans-and-apps).

**ADMS.** The "push" protocol used by ZKTeco and eSSL attendance terminals. The terminal sends its punches to a server address. See [Time devices](/modules/time-devices).

**Alumni.** Former staff. An alumni login lets them see their record, download documents HR shared and ask for letters, and nothing else. See [Alumni](/modules/alumni).

**API.** Application programming interface: a way for software to talk to software. MarichiHR's web app uses the API, and other systems can use the key-based integration API. See [REST API](/integration/rest-api).

**API key.** A secret string beginning `mhr_` that identifies an outside system. It carries scopes and is stored only as a hash. See [API security](/security/api-security).

**App (installable app).** One of the switchable parts of a company's workspace: payroll, leave, attendance, expenses, exits. A company installs only the ones it wants.

**Approval chain.** A configured sequence of approvers for a type of request, such as leave. Unless a chain is set, the direct manager approves.

**Archive.** To retire a record without deleting it. An archived person loses their login and can be reinstated. MarichiHR uses an `active` flag rather than deleting records.

**Atlas.** MongoDB Atlas, the hosted service where the production database runs.

**Attendance lock.** Making a pay period's attendance read-only before payroll runs, so numbers cannot change under the run.

**Audit log.** The permanent record of who did what and when. See [Audit log](/security/audit-log).

## B

**Backup.** A copy of the database taken so data can be restored after a mistake. MarichiHR keeps an encrypted nightly backup for 14 days. See [Backups](/operations/backups).

**Bank file.** The file a company uploads to its bank to pay salaries. MarichiHR can produce several layouts.

**bcrypt.** A deliberately slow method for storing passwords so that stolen data cannot be reversed. MarichiHR stores only bcrypt hashes of passwords.

**Blackout.** Dates when leave cannot be taken, set by the company.

## C

**Calibration.** In performance reviews, adjusting ratings across a team so managers are consistent. A reason is recorded for each change.

**Carry forward.** Moving unused leave into the next year, within limits.

**Clearance.** Sign-off by a department (IT, finance, and so on) that a leaving person has returned what they owe. See [Exits](/modules/exits).

**Company slug.** The short unique address name of a company, such as `my-company`. It appears in the workspace address and in single sign-on links.

**Confirmation.** The decision at the end of probation that a new person becomes permanent. See [Confirmation](/modules/confirmation).

**Contract component.** A fixed amount attached to one person's contract (for example a transport amount) that a salary rule can read.

**Cycle (payroll cycle).** One payroll run for a pay period, from Draft to Disbursed.

## D

**DigiTax.** The service that connects businesses to ZRA Smart Invoice.

**Disburse.** The final payroll step, after which the run is locked for good and payslips are released. See [Payroll overview](/payroll/overview).

**Domain event.** A small record of something that happened, such as leave approved. Events trigger notifications, rules and webhooks. See [Events and jobs](/architecture/events-and-jobs).

**DMARC, DKIM, SPF.** Three email settings on a domain that prove mail really comes from it. They help messages reach inboxes instead of spam.

## E

**Embedding (face).** A list of numbers that describes a face, calculated in the browser. MarichiHR compares numbers, never keeps a face template from a terminal, and stores readings encrypted.

**Employee code.** The readable ID of a person in a company, such as `EMP0007`. Used by the API.

**Encashment.** Paying cash for unused leave days.

**Enforce (SSO).** A setting that stops ordinary users signing in with a password. See [SSO](/integration/sso).

**ERP.** Enterprise resource planning: the accounting and business system a finance team uses, such as QuickBooks, Xero or Zoho Books.

**Event pump.** The loop inside the API that takes recorded events every five seconds and delivers them to handlers, rules and webhooks.

## F

**Feature (plan feature).** A switch such as `api` or `sso` that a plan includes or an add-on unlocks.

**Field-level encryption.** Encrypting a single sensitive value, such as a bank account number, on its own. See [Data protection](/security/data-protection).

**Final settlement (F&F).** The last payment to a leaving person: remaining salary, leave encashment and deductions.

**Flexi basket.** A pay option where a person splits part of their pay between allowances.

## G

**Geofence.** A circle on a map around an office. Clock-ins outside it can be flagged.

**GeoMark.** The module that checks a clock-in with a selfie and location. It flags oddities for review and does not block people.

**Grade band.** A pay range for a job level.

**Grievance.** A confidential complaint raised by an employee, with case number such as GRV-0012.

## H

**Hash.** A one-way fingerprint of data. The same input gives the same fingerprint, but you cannot work backwards. Used for passwords, API keys and the audit chain.

**Hash chain (audit).** Each audit entry's seal includes the previous entry's, so changing or removing an old entry breaks the chain and is detected.

**HMAC.** A hash made with a secret key, used to sign webhooks so receivers can prove the sender.

**HRBP (HR business partner).** An HR admin limited to certain departments.

## I

**Idempotency / idempotent.** An operation is idempotent when doing it twice has the same effect as doing it once. Event handlers and accounting pushes are built this way. See [Webhooks](/integration/webhooks).

**Idempotency key.** A unique label sent with a request so the receiver can recognise and ignore a repeat. Accounting pushes use the journal reference.

**Identity provider (IdP).** The service that knows people's passwords and vouches for them, such as Microsoft Entra ID or Okta.

**ISO 20022 (pain.001).** An international XML format for payment instructions that many banks accept.

## J

**Job (scheduled job).** A task that runs on a timetable, such as the nightly absent marking. Times are in UTC.

**JWT.** JSON Web Token: the signed format of access tokens.

**Journal.** A balanced accounting entry (debits equal credits) produced from a payroll run.

## L

**Liveness check.** A test that a camera shows a live person, such as asking them to turn their head.

**Legal entity.** A registered company inside a workspace. A workspace can hold several.

## M

**Maker-checker.** A rule that one person prepares a change and a different person approves it. Used for bank details, payroll inputs and the two payroll approvals.

**MFA.** Multi-factor authentication: a second proof at sign-in, here a code from an authenticator app.

**Module.** A functional area such as Leave or Recruitment. Some are gated by plan.

**Mobile money.** Wallet-based payment by mobile phone, such as MTN MoMo or Airtel Money. MarichiHR records the method and number but does not send the payment.

**Multi-tenant.** One system serving many companies, each isolated from the others. See [Multi-tenancy](/architecture/multi-tenancy).

## N

**NAPSA.** The National Pension Scheme Authority of Zambia. Employees and employers contribute to it, up to a ceiling. The rates and ceiling are kept in statutory tables.

**NHIMA.** The National Health Insurance Management Authority of Zambia. Employees and employers contribute to national health insurance.

**Net pay.** What a person receives after deductions and tax.

**Nonce.** A one-time random value used in sign-in to stop replay of old responses.

## O

**OIDC.** OpenID Connect: the standard for signing in with a company identity provider.

**Off-cycle run.** A payroll run outside the normal monthly one, for example a bonus or correction.

**Org unit.** A department or other unit in the company structure.

**OpenAPI.** A standard file format that describes an API so tools can read it. MarichiHR publishes one at `/api/v1/docs/openapi.json`.

## P

**Pay group.** A set of people paid on the same schedule, such as weekly casuals.

**PAYE.** Pay As You Earn: income tax taken from pay each month. In Zambia it is paid to the Zambia Revenue Authority.

**Payslip.** The statement of one person's pay for a period.

**Payslip line.** One row on a payslip, such as basic pay, housing, NAPSA or PAYE.

**PKCE.** Proof Key for Code Exchange: a way of making sign-in codes useless to anyone who steals them.

**Plan.** A package of features: Payroll only, Starter, Growth or Enterprise.

**Probation.** The first period of employment before confirmation.

**Pro-rata.** Scaled by part of a period, such as pay for a part month.

## R

**Rate limit.** A cap on how many requests are allowed in a time window, to prevent abuse.

**RBAC.** Role-based access control: permissions given through roles.

**Redis.** A very fast in-memory store used for rate limits and one-time codes.

**Refresh token.** A long-lived secret (30 days) used to get new access tokens. It can be revoked.

**Regularisation.** A correction to an attendance record, such as a missed clock-out, which a manager approves.

**Roster.** The planned shifts for a team.

## S

**Salary structure.** A reusable template of pay rules for a group of people.

**Salary rule.** One formula inside a structure, for example housing is 25 per cent of basic.

**Sandbox.** A test company with made-up data that resets nightly. See [Sandbox](/operations/sandbox).

**Scope.** A single permission on an API key, such as `employees:read`.

**Slug.** See *Company slug*.

**SLA.** Service level agreement: a target time, such as a leave approval within 24 hours.

**SSO.** Single sign-on: signing in with an account from another service.

**Statutory table.** A table of tax or contribution rates and bands set by law, each citing its source.

## T

**Tenant.** One company's private space in the system. All its data carries its tenant id.

**TDS.** Tax deducted at source: India's income-tax withholding on salary.

**TOTP.** Time-based one-time password: the 6-digit code that changes every 30 seconds in an authenticator app.

**TPIN.** Taxpayer Identification Number issued by the Zambia Revenue Authority.

## V

**Vault (backup).** The separate database where encrypted backups are stored.

## W

**Webhook.** A call MarichiHR makes to your server when something happens. See [Webhooks](/integration/webhooks).

**Workspace.** A company's own area inside MarichiHR, reached by its company address.

## Z

**ZRA.** Zambia Revenue Authority, the national tax authority.

**ZRA Smart Invoice.** ZRA's electronic invoicing system. MarichiHR can send expense purchases to it through DigiTax.
