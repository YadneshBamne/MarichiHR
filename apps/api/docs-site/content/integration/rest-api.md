---
title: REST integration API
description: Reference for the key-based API that lets other systems read people, leave and attendance, add or change people, apply leave and send clock-ins.
order: 2
---

**In short.** The integration API is a small, stable set of eight REST calls under `/api/v1/integration`. A System admin creates an API key with the scopes it needs, and the other system sends that key in a header. A key sees only its own company, is limited to 120 requests a minute, and can never read pay, bank or identity data. The same description is published live as a readable page and as an OpenAPI file, so Postman, Swagger and code generators can use it directly.

## Where to find the live guide

The guide is built on the server from the same description the code is checked against, so it is always in step with the running version. No key is needed to read it.

| What | Address |
|---|---|
| Field-by-field reference | [API reference](/integration/api-reference) (also reached from `/api/v1/docs`) |
| OpenAPI 3.1 file (for Postman, Swagger, code generators) | `/api/v1/docs/openapi.json` |
| Base address of the calls | `/api/v1/integration` |

Put your API host in front of each, for example `https://<your-api-host>/api/v1/integration/employees`. The guide page uses no scripts and is served with a strict content security policy.

## Before you start

**The company needs the API feature.** It is part of the Enterprise plan, or can be bought as an add-on to another plan. Without it every call answers `403` with `NOT_IN_PLAN`. See [Plans and apps](/architecture/plans-and-apps).

**Creating a key.** A System admin opens Settings, then Integrations, then API keys, names the key, chooses its scopes, and may set an expiry date (it must be in the future). The key is shown **once**. MarichiHR stores only a keyed hash of it, so a lost key cannot be looked up again: revoke it and make a new one. Creating and revoking keys is written to the audit log. Behind the screen the calls are `POST /api/v1/automation/api-keys` and `POST /api/v1/automation/api-keys/<id>/revoke`, which need a signed-in System admin.

**Scopes.** A scope is one permission. A key gets only what you tick, so a reporting tool can hold read scopes and a device bridge can hold only `attendance:write`.

| Scope | Allows |
|---|---|
| `employees:read` | List people |
| `employees:write` | Add a person, change a person |
| `org:read` | List departments |
| `leave:read` | Read approved leave |
| `leave:write` | Apply leave for someone |
| `attendance:read` | Read daily attendance |
| `attendance:write` | Send clock-ins and clock-outs |

A call without its scope answers `403` with the message `This key does not have the <scope> scope`.

## Authentication

Send the key on every request in the `Authorization` header:

```
Authorization: Bearer mhr_<48 hex characters>
```

A key is `mhr_` followed by 48 hexadecimal characters. The server checks the format first, then looks the key up by its hash, then checks that it is active, not expired, and that its company is active. A missing, malformed, revoked or expired key all answer `401` with the same message, so a caller learns nothing about which keys exist.

> **Important:** treat a key like a password. Keep it on a server, never in a web page or mobile app. Use one key per connected system so you can revoke one without breaking the others.

## Conventions

**Identifiers.** People are identified by **employee code** (for example `EMP0007`) or by **work email**. The response field is called `employeeId` but always holds the employee code. Departments, job titles and offices are given **by name**, not by internal id. Names are matched without regard to upper or lower case. An unknown name answers `400` with a message such as `No department called "Sales"`.

**Dates and times.** Dates are `YYYY-MM-DD`. Date-times are ISO 8601; clock-in times must carry a time zone offset.

**Paging.** Lists take `limit` (1 to 500, default 100) and `offset` (default 0). Responses include `total`, `limit` and `offset`, so you can loop until `offset + limit >= total`.

**Rate limit.** 120 requests per minute per key, counted in one-minute windows. Past that, calls answer `429`. Wait for the next minute and retry.

> **Note:** the counter lives in Redis. If Redis is unreachable, the limit is skipped rather than blocking calls, so the limit is a protection, not a guarantee. See [Limitations](/reference/limitations).

**Errors.** A failed call returns the matching HTTP status and a body like this:

```json
{ "success": false, "code": "VALIDATION_ERROR", "message": "Give the department" }
```

`message` is plain words you can show to a person. `code` is present on most errors. Validation failures also carry a `fieldErrors` list. Typical statuses are `400` (bad input), `401` (key problem), `403` (missing scope or plan), `404` (no such person), `409` (a clash such as a duplicate email) and `429` (rate limit).

**Same rules as the app.** Writes go through the same services as the web app: validation, audit log, events and notifications all apply. The actor recorded is the person who created the key.

## Quick start in 5 minutes

You can try everything below without touching real data, using the [sandbox](/operations/sandbox) company. Ask the MarichiHR operator for the sandbox API key. Then:

```bash
export HOST=https://<your-api-host>
export KEY=mhr_<your-sandbox-key>

# 1. Is my key working? List the departments.
curl -s "$HOST/api/v1/integration/org-units" -H "Authorization: Bearer $KEY"

# 2. Read the first five people.
curl -s "$HOST/api/v1/integration/employees?limit=5" -H "Authorization: Bearer $KEY"

# 3. Add a person (the department name must exist in step 1).
curl -s -X POST "$HOST/api/v1/integration/employees" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"firstName":"Test","lastName":"Person","workEmail":"test.person@sandbox.marichihr.invalid","hireDate":"2026-12-01","department":"Operations"}'
```

If step 1 answers `401` the key is wrong. If it answers `403 NOT_IN_PLAN` the company lacks the API feature. Anything you add vanishes at the nightly reset.

## The eight calls

### List people: `GET /employees`

Lists people with work details only: no personal, identity, pay or bank data. Scope `employees:read`.

| Parameter | Type | Meaning |
|---|---|---|
| `limit`, `offset` | integer | Paging |
| `status` | `active` (default) or `all` | `all` includes people who have left |
| `updatedSince` | ISO date-time | Only people changed at or after this time, for incremental syncing |

```bash
curl -s "$HOST/api/v1/integration/employees?status=all&updatedSince=2026-12-01T00:00:00Z&limit=2" \
  -H "Authorization: Bearer $KEY"
```

```json
{
  "total": 41, "limit": 2, "offset": 0,
  "data": [
    {
      "employeeId": "EMP0007", "firstName": "Ellen", "lastName": "Banda",
      "workEmail": "ellen.banda@example.com",
      "department": "Finance", "jobTitle": "Accountant", "office": "Lusaka",
      "managerEmployeeId": "EMP0002", "employmentType": "full_time",
      "status": "active", "hireDate": "2024-03-04", "exitDate": null,
      "updatedAt": "2026-12-02T08:15:40.000Z"
    }
  ]
}
```

`status` is the person's employment status, or `exited` when the person is no longer active. Rows are sorted by employee code, so paging is stable. For a nightly sync, store the time of your last run and send it as `updatedSince`.

### Add a person: `POST /employees`

Creates an employee record. The person gets **no login**; HR grants that in the app. Scope `employees:write`.

| Field | Required | Notes |
|---|---|---|
| `firstName`, `lastName` | yes | Up to 80 characters |
| `workEmail` | yes | A valid email |
| `hireDate` | yes | `YYYY-MM-DD` |
| `employmentType` | no | Default `full_time` |
| `mobileWork` | no | Work phone |
| `taxJurisdiction` | no | Two-letter country code such as `ZM` |
| `department`, `jobTitle`, `office` | no | By name. The department is required unless the company has only one |
| `managerEmployeeId` | no | Employee code or work email of the manager |

Unknown fields are refused (`400`), so a typo cannot silently drop data.

```bash
curl -s -X POST "$HOST/api/v1/integration/employees" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"firstName":"Mwila","lastName":"Phiri","workEmail":"mwila.phiri@example.com",
       "hireDate":"2026-12-01","department":"Finance","jobTitle":"Accountant",
       "office":"Lusaka","managerEmployeeId":"EMP0002"}'
```

```json
{ "data": { "employeeId": "EMP0042", "firstName": "Mwila", "lastName": "Phiri", "workEmail": "mwila.phiri@example.com" } }
```

The response status is `201`. The same company rules apply as in the app, for example a work email already in use is refused with `409`. An `employee.created` event is recorded and reaches your webhooks and rules.

### Change a person: `PATCH /employees/{code}`

Send only the fields to change. `{code}` is the employee code or work email. Scope `employees:write`.

Allowed fields: `firstName`, `lastName`, `mobileWork`, `employmentType`, `department`, `jobTitle`, `office`, `managerEmployeeId`. Anything else is refused.

```bash
curl -s -X PATCH "$HOST/api/v1/integration/employees/EMP0042" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"department":"Operations","managerEmployeeId":"ellen.banda@example.com"}'
```

```json
{ "data": { "employeeId": "EMP0042", "updated": ["department", "managerEmployeeId"] } }
```

`404` means no such person. `400` means a value is not allowed, for example a department that does not exist or a manager loop.

### List departments: `GET /org-units`

Scope `org:read`. Returns every active department, sorted by name. Use it to learn which names are valid for the calls above.

```json
{
  "total": 2,
  "data": [
    { "id": "8f0c…", "name": "Finance", "type": "department", "parentId": "1a2b…" },
    { "id": "1a2b…", "name": "Head office", "type": "company", "parentId": null }
  ]
}
```

### Read approved leave: `GET /leave`

Returns **approved** leave that overlaps a date range. Scope `leave:read`. The range may be at most 366 days.

| Parameter | Required | Meaning |
|---|---|---|
| `from`, `to` | yes | `YYYY-MM-DD`, `from` not after `to` |
| `limit`, `offset` | no | Paging |

```bash
curl -s "$HOST/api/v1/integration/leave?from=2026-12-01&to=2026-12-31" -H "Authorization: Bearer $KEY"
```

```json
{
  "total": 1, "limit": 100, "offset": 0,
  "data": [
    { "employeeId": "EMP0007", "leaveType": "ANNUAL", "leaveTypeName": "Annual leave",
      "paid": true, "startDate": "2026-12-14", "endDate": "2026-12-18", "days": 5 }
  ]
}
```

Pending and rejected requests are not included. A leave that starts before `from` but ends inside the range is included, because it overlaps.

### Apply leave for someone: `POST /leave`

For example from a time-off kiosk. The request goes to the person's manager for approval like any other, and notifications are sent as usual. Scope `leave:write`.

| Field | Required | Notes |
|---|---|---|
| `employeeId` | yes | Employee code or work email |
| `leaveType` | yes | Leave type code (`ANNUAL`) or name |
| `startDate`, `endDate` | yes | `YYYY-MM-DD` |
| `reason` | no | Up to 500 characters |

```bash
curl -s -X POST "$HOST/api/v1/integration/leave" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"employeeId":"EMP0007","leaveType":"ANNUAL","startDate":"2026-12-14","endDate":"2026-12-18","reason":"Family visit"}'
```

```json
{ "data": { "id": "c3a1…", "status": "pending", "totalDays": 5 } }
```

The leave rules of the company apply: overlapping leave, back-dating beyond the allowed window and blackout dates answer `400`. `404` means no such person.

### Attendance by day: `GET /attendance`

Scope `attendance:read`. The range may be at most 31 days. Parameters are `from`, `to` (required) and `limit`, `offset`.

```json
{
  "total": 1, "limit": 100, "offset": 0,
  "data": [
    { "employeeId": "EMP0007", "date": "2026-12-01", "status": "present",
      "checkIn": "2026-12-01T06:02:11.000Z", "checkOut": "2026-12-01T14:58:30.000Z", "workedHours": 8.9 }
  ]
}
```

Times are in UTC. `status` is the day's status in MarichiHR, such as `present` or `absent`.

### Send clock-ins: `POST /punches`

For biometric devices and turnstiles that you connect yourself. Up to 500 punches per call. Scope `attendance:write`.

| Field | Required | Notes |
|---|---|---|
| `employeeId` | yes | Employee code or work email |
| `at` | yes | ISO date-time **with a time zone offset**, for example `2026-12-01T08:02:11+02:00` |
| `type` | yes | `in` or `out` |
| `deviceId` | no | Your device name, up to 80 characters |

```bash
curl -s -X POST "$HOST/api/v1/integration/punches" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"punches":[{"employeeId":"EMP0007","at":"2026-12-01T08:02:11+02:00","type":"in","deviceId":"gate-1"},
                  {"employeeId":"EMP0007","at":"2026-12-01T16:58:00+02:00","type":"out","deviceId":"gate-1"}]}'
```

```json
{ "accepted": 2, "skipped": [] }
```

Punches are processed in time order. Some are **skipped and reported, not failed**: unknown people (`unknown person`), days locked for payroll (`day is locked for payroll`), a clock-in when the person is already in (`already in`), and a clock-out with nothing to close (`no clock-in to close`). Each skipped item lists `employeeId`, `at`, `status` and `reason`. This makes it safe to resend a batch after a network failure: repeats are skipped, not doubled. The day is worked out in the company's own time zone. Hours of several in-and-out pairs on one day are added together.

> **Note:** terminals from ZKTeco, eSSL and Hikvision do not need this call. They push straight to MarichiHR. See [Time devices](/modules/time-devices).

## What the API deliberately does not do

- It never returns salary, contracts, payslips, bank details, identity numbers or dates of birth.
- It cannot archive or delete a person. That is a deliberate gap for now: see [Limitations](/reference/limitations).
- It cannot approve leave, run payroll or change roles.

## Tips for reliable integrations

1. **Sync incrementally** with `updatedSince` rather than reading everything each time.
2. **Prefer webhooks to polling** for change notices, then fetch details with the API. See [Webhooks](/integration/webhooks).
3. **Handle `429`** with a pause until the next minute rather than retrying instantly.
4. **Resend safely.** Punches skip repeats. For person creation, check first with `GET /employees` because a second create with the same email is refused.
5. **Log the `message` text** of errors. It is written for humans and usually says exactly what to fix.
