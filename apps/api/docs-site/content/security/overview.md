---
title: Security overview
description: The MarichiHR security model on one page: principles, layers, what is protected and how, the threats we defend against, and what is not covered.
order: 1
---

**In short.** MarichiHR holds the most sensitive data a company has: who people are, where they live, what they are paid and where the money goes. The security model is built in layers, so that one mistake in one layer is not enough to expose anything. Every request is authenticated, checked against the person's role, narrowed to one company, and written to a tamper-evident log where it matters. The most sensitive values (bank and mobile money numbers, authenticator secrets, face readings, backups) are also encrypted inside the database. This page is the map; the other security pages go deep on each layer, and the [limits](#what-is-not-covered) are listed plainly at the end.

## Principles

Five rules shape the code. They are repeated in the developer handbook and enforced by review and by tests.

1. **Deny by default.** A route that is not explicitly opened to a role is closed. Where a record is not allowed, the API usually answers "not found" rather than "forbidden", so that nobody can probe for what exists.
2. **Every query carries the company.** All data belongs to one company (a *tenant*). The company id comes from the signed-in person's token, never from the request body or URL. See [Multi-tenancy](/architecture/multi-tenancy).
3. **Pay is separate from people.** HR administrators run the people side of the system but never see anyone else's salary. Pay belongs to payroll administrators. See [Roles and permissions](/security/roles-and-permissions).
4. **Two people for money.** Anything that moves money or changes who gets paid needs a second, different person to check it (maker-checker).
5. **Never trust the request.** Bodies are validated against strict schemas, uploads are checked by their contents, outbound calls to company-supplied addresses are restricted, and error messages do not leak internals. See [API security](/security/api-security).

## The layers

```mermaid
flowchart TB
    A[Network and transport: HTTPS, helmet headers, CORS]
    B[Authentication: passwords, MFA, SSO, tokens]
    C[Authorisation: roles, permissions, scope, approvals]
    D[Tenant isolation: every query scoped to one company]
    E[Data protection: field encryption, hashing, signed file links]
    F[Audit: append-only log, hash chain, verify check]
    G[Operations: encrypted backups, secrets in host settings, retention jobs]
    A --> B --> C --> D --> E --> F --> G
```

### Network and transport

The web app is served by Vercel and the API by Railway, both over HTTPS; the database is MongoDB Atlas, reached over TLS. The API sets security headers with `helmet` (`apps/api/src/app.ts`) and allows browser calls only from the one web address configured in `CLIENT_URL` (CORS with credentials, a single origin, not a wildcard). The API trusts a configured number of proxy hops (`TRUST_PROXY`) so that the client address used for rate limits is the visitor's, not the proxy's.

### Authentication

People sign in with email and password (bcrypt, cost 12). Access tokens are short-lived JWTs (15 minutes by default); refresh tokens last 30 days and rotate on every use. Authenticator-app multi-factor authentication (MFA) with recovery codes is available to everyone, and a company can require it for all of its administrators. A company can also connect its own identity provider with OpenID Connect single sign-on. Repeated failures lock an account for 15 minutes. Details: [Authentication](/security/authentication).

### Authorisation

Six roles plus a restricted `alumni` role decide what a person can reach. A role grants coarse permission strings (for example `payroll:run`); services then apply finer rules such as "only the manager above this person" or "never your own request". Managers see their reporting subtree; an HR business partner sees only the departments assigned to them. Details: [Roles and permissions](/security/roles-and-permissions).

### Tenant isolation

Many companies share one database and one API process. Isolation is **logical**: every collection that holds company data has a `tenantId`, and every query filters on it. There is no database per company. The tests create a second company and prove that the first cannot read, change or even detect it. See [Multi-tenancy](/architecture/multi-tenancy).

### Data protection

Bank account and mobile money numbers, identity document numbers, MFA secrets, single sign-on client secrets, webhook signing secrets, ERP connection tokens and face readings are encrypted in the database with AES-256-GCM. Passwords are hashed. API keys and one-time links are stored only as hashes. Files live in private object storage and are downloaded through links that expire in about a minute. Details: [Data protection](/security/data-protection).

### Audit

Sensitive actions write a row to the audit log with who, what, when, and where from. A background job chains the rows together with SHA-256 so that editing or deleting a row afterwards can be detected, and the Audit page has a "verify" check. Details: [Audit log](/security/audit-log).

### Operational

The database is backed up every night, encrypted, and the newest 14 days are kept. Secrets live in the host's settings (Railway, Vercel), not in the code repository. Data with a retention period (audit entries, closed grievances, clock-in photos, location trails) is deleted by scheduled jobs. See [Backups](/operations/backups) and [Configuration](/operations/configuration).

## What is protected, and how

| Data | Where it lives | Protection |
|---|---|---|
| Passwords | `users.passwordHash` | bcrypt, cost 12; never returned by the API |
| Access token | Browser memory | JWT signed with `JWT_ACCESS_SECRET`, 15 minutes |
| Refresh token | `refresh_tokens` | Random 512-bit value, 30 days sliding, rotated; revoked on password change |
| Bank account numbers | `employees` | AES-256-GCM; API returns only the last four digits |
| Mobile money numbers | `employees` | AES-256-GCM; last four digits only |
| Identity document numbers | employee identities | AES-256-GCM plus a keyed hash for duplicate checks |
| MFA secret | `users.mfaSecret` | AES-256-GCM; recovery codes stored only as SHA-256 hashes |
| SSO client secret | tenant SSO settings | AES-256-GCM; shown as "set" and never returned |
| Webhook signing secret | webhook record | AES-256-GCM; shown once at creation |
| API keys | API key record | Keyed HMAC hash only; the key is shown once |
| Password reset and welcome links | `password_resets` | SHA-256 of the token; single use; expire in 1 hour or 7 days |
| Face readings | face enrolments | AES-256-GCM; numbers only, no photo is used for matching |
| Documents and receipts | Object storage | Private bucket; 60-second signed download links; checked by file signature on upload |
| Salaries and payslips | payroll collections | Visible only to the person, payroll administrators and compliance officers |
| Audit log | `audit_logs` | Role-filtered on read; SHA-256 hash chain; 7-year retention |
| Backups | A separate database in the same cluster | AES-256-GCM, checksummed, 14 days |

## Threats we defend against

| Threat | How it is handled |
|---|---|
| **Guessing or stuffing passwords** | Strong-password rule (10+ characters, letter and number), 10 failures per email and address, and 10 per email across all addresses, then a 15-minute lock; warnings in the audit log; optional MFA. |
| **Stolen access token** | It expires in 15 minutes and stops working at once when the person's password changes, they are archived, or their exit is paid. |
| **Stolen password** | MFA, and a company can make MFA mandatory for administrators. |
| **One company reading another's data** | Tenant id taken from the token and applied to every query; denied reads answer 404; covered by tests. |
| **A staff member overreaching** | Roles with narrow permissions; HR cannot see pay; people cannot approve their own requests; maker-checker on money. |
| **One person committing payroll fraud** | Two different payroll administrators approve a run; bank details are verified by someone other than the person who typed them; contracts and salary revisions need a second person. |
| **Tampering with the audit trail** | Hash chain; edits and deletions are detected by the verify check. |
| **Injection through input** | Strict schemas on every body, parameterised database access, HTML stripped from public form text, CSV exports neutralise spreadsheet formulas. |
| **Malicious uploads** | Size limits, allow-lists of types, file content checked against its claimed type, files stored outside the database and never served directly. |
| **Server-side request forgery through webhooks** | https only, public addresses only, checked when saved and again when sent, the connection is pinned to the checked address, redirects are not followed. |
| **Abuse of public pages** | The public careers form has a hidden trap field, a minimum fill time, per-address, per-email and per-company limits. |
| **Forged requests from a website** | Tokens travel in the `Authorization` header, not in cookies, so a hostile page cannot make the browser attach them; CORS allows one origin. |
| **Losing data** | Nightly encrypted backups with a restore tool for everything or one company. |

## What is not covered

Honesty matters more than a long list of features. These are the known limits today.

- **No SAML.** Single sign-on uses OpenID Connect only (which covers Microsoft Entra ID, Okta, Google Workspace and Keycloak). Providers that offer only SAML cannot be connected.
- **Logical, not physical, tenant isolation.** All companies share one database and one API. Isolation depends on the code always applying the tenant filter. A customer that needs a dedicated database or a dedicated deployment is not served by the current design.
- **Backups live in the same cluster.** The nightly backup is encrypted but stored in a separate database on the same MongoDB cluster as the live data. It protects against mistakes and bad changes, not against losing the whole cluster; a script copies a day to another computer, but that copy is a manual step. See [Backups](/operations/backups).
- **Documents and photos are not encrypted by the application.** They sit in private object storage, protected by the provider's encryption at rest and by signed links, but there is no per-file application-level encryption.
- **A refresh token in the browser can be used until it expires or is revoked.** The database stores only a fingerprint of each token, so a database copy cannot sign anyone in, but the token itself sits in the browser's local storage, so a cross-site scripting flaw in the web app would expose it. That is why the access token is short-lived and why sessions can be revoked at once.
- **Rate limits need Redis.** If Redis is unreachable, the API keeps working and the limits are skipped for that period (it fails open, on purpose, so that people can still sign in).
- **No custom roles.** The seven roles are fixed. A company cannot define its own permission sets.
- **Audit chain limits.** Entries are sealed every ten minutes, so an entry changed within that window is not covered, and someone with full database access could rebuild the entire chain. The check proves the log was not quietly edited through the application or by a partial edit.
- **No independent security certification is claimed.** This documentation describes controls that are implemented and tested by the team; it does not report an ISO 27001 or SOC 2 audit or a third-party penetration test.
- **Device pushes have no real login.** Biometric terminals identify themselves by serial number only. See [API security](/security/api-security).

See also [Limitations](/reference/limitations) for the product-wide list.
