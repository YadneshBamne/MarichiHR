---
title: Webhooks
description: How MarichiHR calls your system when something happens: registration, the 24 events, payload, signature, retries and the delivery log.
order: 3
---

**In short.** A webhook is an address on your server that MarichiHR calls with a small JSON message whenever a chosen event happens, such as leave being approved or a payroll run being paid. Each call is signed so you can prove it came from MarichiHR. If your server does not answer with a success code, MarichiHR retries up to six times in total, with growing gaps. Webhooks are part of the `api` plan feature and are managed by System admins.

## Why webhooks instead of polling

You could ask the [REST API](/integration/rest-api) every minute whether anything changed. That wastes requests and still delays the news by up to a minute. A webhook turns this around: MarichiHR tells you within seconds, and you fetch details only when needed. Typical jobs are creating an account in another product when `employee.created` arrives, removing access when `employee.archived` arrives, or updating a rota when leave is approved.

## Registering a webhook

A System admin registers webhooks in Settings, then Integrations, then Webhooks. Behind the screen, these calls need a signed-in System admin and the `api` feature.

| Call | Purpose |
|---|---|
| `GET /api/v1/automation/webhooks` | List webhooks (the secret is never returned) |
| `POST /api/v1/automation/webhooks` | Register one |
| `PUT /api/v1/automation/webhooks/<id>` | Change its name, address, events or active flag |
| `GET /api/v1/automation/webhooks/<id>/deliveries` | The last 50 deliveries |
| `POST /api/v1/automation/webhooks/<id>/ping` | Send a test delivery now |
| `POST /api/v1/automation/deliveries/<id>/redeliver` | Try a delivery again from scratch |

A registration looks like this:

```json
{
  "name": "Account provisioning",
  "url": "https://hooks.example.com/marichihr",
  "events": ["employee.created", "employee.archived"],
  "active": true
}
```

`name` is 2 to 80 characters, `url` is at most 500 characters, `events` has between 1 and 40 names from the catalogue below, and unknown fields are refused. The answer includes `signingSecret`, a string starting `whsec_`. **It is shown once.** MarichiHR keeps it encrypted (AES-256-GCM, see [Data protection](/security/data-protection)) and cannot show it again. If you lose it, register a new webhook. Registering and changing a webhook is written to the [audit log](/security/audit-log).

### Address rules

MarichiHR will not call just any address. The rules protect other systems and MarichiHR itself from being tricked into reaching internal networks (a trick known as server-side request forgery).

- The address must start with **`https://`**. Plain http is refused.
- It must not contain a username or password. Put credentials in the signing secret instead.
- The host name must resolve, and **every address it resolves to must be public**. Private, loopback, link-local, carrier-grade NAT and multicast ranges are refused (for example 10.x, 127.x, 172.16 to 31, 192.168.x, 169.254.x).
- The check is made again **at send time**, and the connection goes to the address that was just checked, not to a fresh DNS answer. A name that flips to an internal address after registration cannot be used to reach it.
- **Redirects are not followed.** A 3xx answer counts as a failure.

For local development, use a tunnelling service that gives you a public https address, or use the [sandbox](/operations/sandbox).

## The events

There are 24 events. They are the same names that [automation rules](/integration/automation) use.

| Event | Fires when |
|---|---|
| `employee.created` | A person is added (by HR, an import, or the API) |
| `employee.updated` | A person's record changes. `changes` lists the field names |
| `employee.archived` | A person is archived. Their login ends |
| `employee.birthday` | It is a person's birthday (daily check, see below) |
| `employee.work_anniversary` | It is a work anniversary of one year or more (daily check) |
| `employee.probation.ending` | Probation ends in 7 days, and again on the day (daily check) |
| `leave.request.submitted` | Leave is applied for |
| `leave.request.approved` | Leave is approved |
| `leave.request.rejected` | Leave is rejected |
| `leave.approval.escalated` | An approval is overdue past its service target (24 hours by default) |
| `attendance.absent.marked` | The nightly check marks someone absent |
| `attendance.exception.flagged` | An attendance exception is flagged. The case produced today is `overtime` (see `exceptionType`), with the hours |
| `contract.activated` | A contract starts |
| `contract.expiring.soon` | A contract expires within 30 days |
| `contract.expired` | A contract has expired |
| `exit.initiated` | An exit (resignation or termination) starts |
| `exit.clearance.completed` | Every department has signed its exit clearance |
| `exit.cancelled` | An exit is cancelled |
| `fnf.paid` | A final settlement is paid. Carries the net amount |
| `payroll.cycle.disbursed` | A payroll run is paid and locked |
| `payslip.released` | A payslip is released to the person. Carries the net pay |
| `policy.published` | A policy is published |
| `announcement.published` | An announcement goes out |
| `grievance.raised` | A grievance is raised. **Never carries who raised it** |

Some notes that matter in practice:

- **Daily checks.** Birthdays, anniversaries and probation endings are produced by a daily job at 04:30 UTC. To avoid noise, the job publishes them **only when a rule or webhook is listening**, and at most once per person per day.
- **Pay events carry amounts.** `payslip.released` includes `netPay` and `currency`; `fnf.paid` includes `netPayable`. Automation rules on these two events are restricted to Payroll admins, because HR never sees pay. Webhook registration checks only that the event name exists, so a System admin could subscribe to them. Subscribe only if the receiving system should know pay amounts, and use a trusted address.
- **Anonymity.** `grievance.raised` carries only the grievance id, never the person who raised it, for webhooks and rules alike.
- Events also exist inside MarichiHR that are **not** in this list (for example `payroll.cycle.started`). They feed internal notifications and are not offered to webhooks.

## What a delivery looks like

Each delivery is an HTTP `POST` with a JSON body of this shape:

```json
{
  "id": "7d3b1c52-3a52-4a52-8f55-0b7b8c1c7f10",
  "type": "leave.request.approved",
  "createdAt": "2026-12-02T09:14:31.220Z",
  "data": {
    "leaveRequestId": "c3a1…",
    "employeeId": "5e91…",
    "approvedBy": "a21f…",
    "leaveTypeName": "Annual leave",
    "totalDays": 5,
    "startDate": "2026-12-14T00:00:00.000Z",
    "endDate": "2026-12-18T00:00:00.000Z"
  }
}
```

`id` is the **event** id. `type` is the event name. `data` differs by event and is the same data automation rules can use. Note that `employeeId` inside `data` is MarichiHR's internal id for the person, not the employee code. To get the code, name or department, call `GET /employees` on the [REST API](/integration/rest-api). `employee.created` is the exception: its data already includes `employeeCode`, `name` and `email`.

Headers on every delivery:

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `User-Agent` | `MarichiHR-Webhooks/1` |
| `X-MarichiHR-Event` | The event name |
| `X-MarichiHR-Delivery` | The delivery id. It stays the same across retries of the same delivery |
| `X-MarichiHR-Signature` | `t=<unix seconds>,v1=<hex>` |

## Verifying the signature

Anyone who learns your webhook address could post fake events to it. The signature lets you reject them. The scheme is:

1. Read the `t` and `v1` parts of `X-MarichiHR-Signature`.
2. Build the text `<t>.<raw body>`, where the body is exactly the bytes received, before any JSON parsing.
3. Compute HMAC-SHA256 of that text with your `whsec_…` secret (the whole string, prefix included) and write it as lowercase hex.
4. Compare with `v1` using a constant-time comparison.
5. Reject the call if `t` is more than a few minutes old. This stops someone replaying an old valid message.

The timestamp is fresh on every attempt, so a retry carries a new signature.

### Node.js

```js
const crypto = require('crypto')
const express = require('express')
const app = express()

// Keep the raw body: the signature covers the exact bytes.
app.post('/marichihr', express.raw({ type: 'application/json' }), (req, res) => {
  const header = req.get('X-MarichiHR-Signature') || ''
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  const t = Number(parts.t)
  const body = req.body.toString('utf8')

  const expected = crypto.createHmac('sha256', process.env.MARICHIHR_WEBHOOK_SECRET)
    .update(`${t}.${body}`).digest('hex')
  const given = Buffer.from(parts.v1 || '', 'hex')
  const ok = given.length === 32 && crypto.timingSafeEqual(given, Buffer.from(expected, 'hex'))
  const fresh = Math.abs(Date.now() / 1000 - t) < 300

  if (!ok || !fresh) return res.status(401).end()
  const event = JSON.parse(body)
  // hand off quickly, then answer
  res.status(200).end()
})
```

### Python

```python
import hmac, hashlib, time, json, os
from flask import Flask, request, abort

app = Flask(__name__)
SECRET = os.environ["MARICHIHR_WEBHOOK_SECRET"].encode()

@app.post("/marichihr")
def receive():
    header = request.headers.get("X-MarichiHR-Signature", "")
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    t = int(parts.get("t", "0"))
    body = request.get_data()  # raw bytes, before any parsing
    expected = hmac.new(SECRET, f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, parts.get("v1", "")):
        abort(401)
    if abs(time.time() - t) > 300:
        abort(401)
    event = json.loads(body)
    return "", 200
```

## Retries and backoff

Your endpoint must answer with any **2xx status within 8 seconds**. Anything else (a non-2xx status, a timeout, a connection error, a redirect) is a failed attempt.

| Attempt | When it is tried |
|---|---|
| 1 | Straight away (within about 5 seconds of the event, the pump interval) |
| 2 | 1 minute after attempt 1 fails |
| 3 | 5 minutes later |
| 4 | 30 minutes later |
| 5 | 2 hours later |
| 6 | 12 hours later |

After the sixth failure the delivery is marked **dead** and no more automatic attempts are made. Retries are picked up by a sweep that runs every 60 seconds, so the real gap can be up to a minute longer than the table. In total a stubborn failure is tried over about 14.5 hours.

A delivery moves through these states: `pending` (queued), `delivered`, `failed` (will retry) and `dead` (gave up). Each row records the attempt count, last HTTP status, last error text and delivered time.

## Delivery log and manual control

The Webhooks screen lists the last 50 deliveries per webhook with their status and last error. Two buttons help:

- **Send test** sends a real signed `webhook.ping` delivery with a short message, recorded like any other. Use it when setting up.
- **Redeliver** resets a delivery to the start (zero attempts) and sends it again immediately. Use it after fixing your server, to replay `dead` deliveries.

If a webhook is switched off or deleted while a delivery is waiting, the delivery is marked dead with the reason `Webhook disabled or event gone`.

## Handling deliveries well

**Delivery is at least once.** A retry after a timeout can arrive even if your first attempt did work. Make your handler **idempotent**, meaning that doing it twice has the same effect as once. The simplest way: store the event `id` from the body, and ignore an id you have already processed.

**Order is not guaranteed.** Events are claimed oldest first, but a retried delivery can arrive after a newer one. If order matters, compare the `createdAt` timestamps, or fetch the current state from the API before acting.

**Answer fast.** Return `200` as soon as you have stored the event, and do the slow work afterwards. The 8-second limit is firm.

**One failing webhook does not block others.** Each webhook has its own delivery rows.

## Limits

- Events are produced in-process on the API server. If the server is down, pending events wait in the database and are delivered when it returns.
- Delivered event records are kept 30 days and then purged.
- Webhooks cover the 24 events above only. There is no webhook for every change in the system.
- There is no event for deactivating a person through the API, because the API cannot do that yet. See [Limitations](/reference/limitations).

See also [Events and jobs](/architecture/events-and-jobs) for how events are recorded, and [API security](/security/api-security).
