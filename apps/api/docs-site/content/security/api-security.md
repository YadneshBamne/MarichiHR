---
title: API security
description: How the HTTP API defends itself: input validation, tenant scoping, rate limits, headers and CORS, API keys, webhook signing, public pages, device endpoints, uploads and error handling.
order: 6
---

**In short.** Every request is checked before it reaches business logic: who is calling, whether they hold the permission, and whether the body matches a strict schema. Data is always filtered to the caller's company. Abuse is slowed by rate limits backed by Redis. Machine access uses revocable API keys with narrow scopes, outbound webhooks are signed and may only go to public https addresses, and the few endpoints open to the internet (careers pages, biometric terminals) have their own protections and their own honest limits.

The Express application is assembled in `apps/api/src/app.ts`; middleware lives in `apps/api/src/middleware/`.

## The request pipeline

```mermaid
flowchart LR
    R[Request] --> H[helmet and CORS]
    H --> P[Body parsing, 10 MB]
    P --> A[authenticate: token, revocation, pwc, msu, policy]
    A --> M[module and plan gate]
    M --> Z[requirePermission or requireRoles]
    Z --> V[validate: zod schema]
    V --> S[Service: tenant scope and access helpers]
    S --> E[Error handler]
```

Each router mounts `authenticate` itself; the order is the same everywhere. Anything that fails produces a JSON error with a code, such as `401`, `403 MODULE_DISABLED` or `403 NOT_IN_PLAN`.

## Request validation

Request bodies, queries and parameters are validated with **zod** schemas through the `validate()` middleware (`validate.middleware.ts`). The rules the code follows:

- Bodies use `.strict()` or an explicit whitelist, so an unknown field is an error rather than being silently accepted. A request body is **never spread into a database call**.
- `validate()` replaces `req.body` with the parsed result, so services only ever see the fields the schema declares.
- Identifiers are checked as UUIDs, dates as `YYYY-MM-DD`, numbers as bounded integers, strings with maximum lengths, and enumerations as closed lists.
- A validation failure answers `400 VALIDATION_ERROR` with the first problem in plain words and a `fieldErrors` list.
- JSON bodies are limited to 10 MB, and the database layer uses structured queries, not string-built queries, so there is no query-injection route from input to the database.

## Tenant scoping

The company id (`tenantId`) is taken from the verified access token, never from the body, the URL or a header. Services load a record **with the tenant in the filter** and answer `404` for anything outside the company, never `403`, so a stranger cannot tell whether an id exists. Writes use "update where id and tenant", never "update where id". See [Multi-tenancy](/architecture/multi-tenancy).

For machine access, the tenant comes from the API key. For public pages it comes from the company's workspace address in the URL, and only that company's published data is reachable.

## Rate limiting

Limits are implemented per feature with Redis counters (there is no global throttle). The main ones:

| Where | Limit | Window |
|---|---|---|
| Sign-in failures per email and address | 10 | 15 minutes |
| Sign-in failures per email, all addresses | 10 | 15 minutes |
| MFA code failures per user | 5 | 15 minutes |
| Forgot-password requests | 3 per email, 20 per address | 1 hour |
| Using reset links | 30 per address | 1 hour |
| New workspace sign-ups | 10 per address, 3 per email | 1 hour |
| Integration API (API key) | 120 requests per key | 1 minute |
| Careers applications | 5 per address, 3 per email (24 h), 60 per company | 1 hour unless stated |
| AI assistant | 40 messages per user | 1 hour |

**Client address.** Limits use the visitor's address (`clientIp()`): the configured number of proxy hops (`TRUST_PROXY`, default 1 in production) decides which forwarded address is believed, and a visitor cannot fake it. The header `CF-Connecting-IP` is believed **only** when the host sets `TRUST_CF_CONNECTING_IP=true`, which is correct only behind Cloudflare. Anywhere else that header is client-controlled, so ignoring it by default keeps an attacker from picking a new address for every request. The per-email and per-account limits do not depend on the address at all.

**Redis dependence.** Redis also carries the one-time codes for single sign-on hand-off and the background job queue. The limits use a helper, `soft()` (`infrastructure/cache/redis.ts`), which gives Redis 1.5 seconds and, if it does not answer, carries on without the limit. This is a deliberate **fail-open** choice: a Redis outage should not stop people signing in or applying for leave. The trade-off is that during an outage the limits are not enforced. The API needs `REDIS_URL` at start-up, so a missing setting is caught at deployment.

## Headers and CORS

- `helmet()` sets the standard protective headers (content-type sniffing off, frame protection, referrer policy, HSTS and others) with its defaults.
- CORS allows **one** origin, the web app's address from `CLIENT_URL`, with credentials, and exposes only `Content-Disposition` so file names work. There is no wildcard origin.
- The API authenticates with an `Authorization: Bearer` header, not cookies. A hostile website therefore cannot make a visitor's browser attach credentials to a request, which removes the usual cross-site request forgery route.
- A response filter strips the key `bankAccountNo` from any JSON, even if a service returned it by mistake.
- Public careers endpoints answer with `Cache-Control: no-store` on errors and on applications, so a failure is never cached.

## API keys (integration API)

For other systems (payroll bureaus, access control, BI tools, HR feeds), a **system administrator** creates a key in Settings. Code: `integrations.service.ts`, `integration-api.router.ts`.

| Aspect | Behaviour |
|---|---|
| Format | `mhr_` followed by 48 hexadecimal characters (24 random bytes) |
| Storage | Only a keyed hash (HMAC-SHA-256 with the encryption key) and a 12-character prefix; the key is **shown once** and cannot be recovered |
| Use | `Authorization: Bearer mhr_...` on `/api/v1/integration/*` |
| Scopes | Chosen at creation, at least one: `employees:read`, `employees:write`, `org:read`, `leave:read`, `leave:write`, `attendance:read`, `attendance:write`. A call without the scope gets `403` |
| Expiry | Optional date, in the future; an expired key is refused |
| Revocation | Immediate, by a system administrator; the key becomes inactive |
| Limits | 120 requests a minute per key (`429` beyond that) |
| Plan | The company's plan must include the API feature, else `403 NOT_IN_PLAN` |
| Visibility | The directory endpoint returns work details only: no personal, identity, pay or bank data |
| Trace | Creation and revocation are audit-logged; last-used time is updated at most once a minute |

A key is bound to one company and cannot reach another. A malformed key is rejected by a pattern check before any lookup. See [REST API](/integration/rest-api).

## Webhooks

Outbound webhooks tell another system that something happened (see [Webhooks](/integration/webhooks)).

**Signing.** Each webhook has a signing secret (`whsec_...`, stored encrypted, shown once). Every delivery carries:

```
X-MarichiHR-Signature: t=1768900000,v1=<hex>
X-MarichiHR-Event: payroll.cycle.disbursed
X-MarichiHR-Delivery: <delivery-id>
```

where `v1` is `HMAC-SHA256(secret, "<t>.<raw request body>")` in hexadecimal. A receiver recomputes it from the timestamp and the body, compares in constant time, and should reject timestamps that are too old to prevent replay.

**Outbound URL protection (`assertPublicUrl`).** Because a company supplies the address, a webhook could be abused to make the server call internal systems (server-side request forgery). The defences:

- Only `https` is accepted; credentials inside the URL are refused.
- The host name is resolved, and the address must be **public**. Private ranges (10/8, 172.16/12, 192.168/16), loopback, link-local (including cloud metadata addresses), carrier-grade NAT, multicast and IPv6 private and mapped addresses are refused.
- The check runs **when the webhook is saved and again just before each delivery**, because DNS can change in between.
- The actual connection is **pinned to the address that was just checked**, with the original host name kept for TLS, so a name that flips to an internal address between check and call still cannot reach it.
- Redirects are **not followed**, and each attempt has an 8-second timeout.

Failed deliveries retry up to six times with growing delays (1, 5, 30, 120 and 720 minutes) and then stop, recorded as dead. The ERP accounting push uses the same signing and address checks, with an `Idempotency-Key` header. SSO provider addresses go through the same `assertPublicUrl` check.

## The public careers endpoints

A company can publish a careers page. These endpoints (`/api/v1/public/careers/...`) need no sign-in, so they are built defensively (`careers.mongo.router.ts`):

- A company's page exists only if the company switched it on, and only openings explicitly published are visible. Unknown companies, closed openings and bad ids all return the **same generic 404**, so nothing can be enumerated.
- The application form has a **hidden trap field**: a bot that fills it gets a friendly "thanks" and nothing is stored.
- A **minimum fill time** of 3 seconds rejects instant automated posts.
- **Limits** apply per address (5 an hour), per email (3 a day) and per company (60 an hour), counted only for real attempts.
- Text from strangers is cleaned: HTML tags and control characters are removed, lengths bounded, email and phone patterns checked, and consent is required.
- The CV must be PDF, DOC or DOCX, up to 5 MB, with the right extension **and** the right first bytes. It is stored privately, with a random file name.
- Applying twice looks identical to applying once, revealing nothing about who has applied. HR gets a note on the existing candidate.
- Every step is audit-logged with no user, because the actor is outside the company.

## The device (ADMS) endpoints

Biometric attendance terminals (ZKTeco and similar) push punches to `/iclock/*`, and Hikvision face terminals to `/hik/<serial>/<token>`. These routes sit **before** the JSON parsers and use plain text.

> **Important:** the terminal protocols have **no real login**. A terminal identifies itself by its serial number only. The protections are therefore limited and should be understood as such.

What is enforced:

- Only serial numbers that a company **registered** and left active are answered; any other serial gets `403 ERROR: unknown terminal`. The company must also have the biometric add-on and the attendance app, or the terminal is treated as unknown.
- Serial numbers are normalised and length-limited; a batch is limited to 1 MB and 5,000 lines.
- Only attendance logs (who and when) are used. Fingerprint and face templates, user lists and photos are acknowledged and dropped, never stored.
- Punches are de-duplicated (a resend is a no-op; a tap within 60 seconds of the last is a duplicate) and old or future punches are ignored or rejected. Each punch carries a status HR can review.
- Hikvision terminals must also present a token derived from the serial and a server secret (compared in constant time).

**Request limits.** The terminal routes (`/iclock` and `/hik`) are limited in this server's memory, so they keep working when Redis is down: 600 requests a minute per address, 180 a minute per serial number, and an address that sends 30 unknown serial numbers or wrong tokens in a minute is refused with `429` for the rest of that minute (this is what guessing looks like). A real terminal talks a few times a minute and never comes near these numbers.

What is **not** protected: anyone who learns a registered serial number can send punches for that terminal, within those limits. Many terminals can speak only plain HTTP, which means those punches may cross the network unencrypted unless a TCP proxy or similar is placed in front. Treat terminal punches as lower-trust than app clock-ins and review the "unknown" and "rejected" lists.

## File uploads

All uploads go through memory (never straight to disk) with hard size limits, and are checked by **content**, not by the name or browser-reported type. Details are on [Data protection](/security/data-protection); in brief, employee documents (10 MB) are matched against PDF, JPEG, PNG, WebP and Word signatures, receipts and helpdesk files (5 MB) are limited to JPEG, PNG, WebP and PDF, and stored file names are sanitised and prefixed with random ids. Downloads are 60-second signed links after an access check.

## Error handling

`error.middleware.ts` is the single exit for errors:

- A known application error (`AppError`) returns its status, a short code and a human message.
- A validation error returns `400 VALIDATION_ERROR` with the fields.
- **Anything else** returns `500 INTERNAL_ERROR` with the fixed message "Something went wrong". The real error, with its stack, goes to the server log only. No stack trace, query text or file path reaches the client.
- Not-found and not-allowed answers for records in another company are identical, so they reveal nothing. Sign-in failures say only "Invalid credentials".

## Limits

- No global rate limit: a few high-cost or public endpoints rely on their own counters. The terminal endpoints have their own limits (above).
- Rate limits fail open when Redis is unavailable.
- No request signing for calls *into* the API other than the API key; there is no mutual TLS or IP allow-list for keys.
- The web application keeps the long-lived refresh token in the browser's `localStorage`, so a cross-site scripting flaw in the web app would expose it. This is a property of every design that keeps tokens in the browser; it is why the access token is short-lived and why refresh tokens rotate and are revoked on password change.
