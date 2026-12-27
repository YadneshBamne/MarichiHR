---
title: The Marichi ecosystem
description: How MarichiHR fits with the other Marichi products, with an explicit status for each link: built, designed, or waiting on other teams.
order: 6
---

**In short.** MarichiHR is a complete product on its own and does not need any other Marichi product to run. It is built so it can be connected to them. Today, one link is working (WhatsApp through Marichi Talks), the general-purpose building blocks for the others exist (API with keys, webhooks, clock-in intake, single sign-on), and the product-specific connectors for Marichi Pulse and CRM are **designed or waiting, not built**. This page is explicit about which is which.

## Status at a glance

| Link | Status | What exists |
|---|---|---|
| Run standalone | **Built** | Everything works with no other Marichi product |
| Marichi Talks (WhatsApp messaging) | **Built** | HR notifications can be sent through Talks. Switch is a setting |
| Central login (one sign-in across products) | **Standards-based, built; not tested against a Marichi login service** | OpenID Connect single sign-on, per company |
| Common person identity | **Built** | Permanent person id and employee code, readable through the API |
| Account creation in other products on hire | **Building block built** | `employee.created` webhook. The other product must listen |
| Access removal in other products on exit | **Building block built** | `employee.archived` webhook. The other product must listen |
| Attendance from other systems | **Built** (generic) | Clock-in intake API. Not specific to Pulse |
| Marichi Pulse connector | **Not built** | A proposal was written; nothing is implemented |
| CRM connector (sales data into payroll and incentives) | **Not built** | Payroll inputs and incentives are ready to receive data |
| Marichi Talks for email | **Not built** | Would need a small adapter |

The word *built* here means the code exists and is covered by tests inside MarichiHR. It does not mean a live two-sided integration has been exercised with the other product.

## Standalone first

MarichiHR is a self-serve, multi-company product. A company signs up, installs the apps it wants (payroll, leave, attendance, expenses, exits), and runs. Nothing calls out to another Marichi service during normal use. This matters because a customer who buys only MarichiHR should not carry the failure risks of a product they do not own. See [Architecture overview](/architecture/overview).

## Marichi Talks: messaging (built)

Marichi Talks is the group's WhatsApp messaging service. MarichiHR sends its HR notifications (approvals waiting, leave decisions, payslip ready, and so on) over WhatsApp using **approved message templates**. WhatsApp only lets a business start a conversation with a pre-approved template, so MarichiHR maps every notification type to one of ten templates, each with two blanks: the person's first name and a one-line detail. A button opens the right page in the app.

The sending code supports two providers, chosen by the setting `WHATSAPP_PROVIDER`:

- Meta's WhatsApp Cloud API directly, or
- **Marichi Talks** (`WHATSAPP_PROVIDER=marichitalks`). Each template is sent as a Talks "API campaign", where the campaign id is the template name, using an account key held in `MARICHITALKS_API_KEY`.

Which of the two is live is a deployment setting, not a code change. The Talks path is covered by tests that use a stand-in server. For a message to leave, four things must hold: the provider is configured, the template is approved there, the company has WhatsApp in its notification channels, and the person has a mobile number and has agreed to WhatsApp. A monthly message limit per company applies, with a warning at 80 per cent. Grievance messages carry only the case number, never the subject. See [Notifications](/architecture/notifications) and [External services](/integration/external-services).

Email is not routed through Talks. Email goes by SMTP through Mandrill. Moving it to Talks would need a small adapter, because Talks has no email path in this code today.

## Central login (standards built, a central service not yet tested)

The wish is simple: a person signs in once and moves between Marichi products without separate accounts. MarichiHR supports this through **OpenID Connect**, the standard that nearly every identity service speaks. A company points MarichiHR at its identity provider, which can be a Marichi central login service if one exists and speaks OpenID Connect, or any other provider. Details are on the [SSO](/integration/sso) page.

What is true today:

- MarichiHR is ready to be the *relying party*, meaning the application that accepts the central login.
- MarichiHR is **not** an identity provider itself. Other products cannot use MarichiHR as their login.
- No Marichi central login service has been connected to it yet, so the combination has not been proven end to end.
- Signing in matches an existing person by email. Another product's accounts do not create MarichiHR users.

For Marichi Pulse specifically, its public developer documentation describes machine-to-machine API sign-in and a "connect once as a person" consent flow, and no documented login provider for opening one product from another. So one-click movement from MarichiHR into the Pulse web app is **waiting on Pulse** providing one.

## Common employee identity (built)

Other systems need a stable way to name a person. MarichiHR gives every person:

- a **permanent internal id** (a UUID) that never changes, which appears as `employeeId` inside event data, and
- an **employee code** such as `EMP0007`, which is unique per company and is what the [REST API](/integration/rest-api) uses as `employeeId`.

Work email is accepted as an alternative handle. A partner product should store the code and the internal id, and use `GET /employees` with `updatedSince` to keep its copy in step.

## Onboarding and offboarding across products (building blocks built)

The questionnaire asks whether hiring can create accounts elsewhere and whether leaving can revoke access elsewhere. The honest answer is *yes, by event*.

```mermaid
sequenceDiagram
  participant HR as MarichiHR
  participant X as Another Marichi product
  HR->>X: webhook employee.created
  X->>X: create the account
  HR->>X: webhook employee.archived
  X->>X: disable the account
```

When a person is added, MarichiHR records `employee.created` and sends it, signed, to every webhook that subscribed. When the person leaves, `employee.archived` is sent. Access to MarichiHR itself ends: the login is switched off and every session (refresh token) is revoked, so nobody can sign in again or renew a session. An access token already issued is short-lived (about 15 minutes) and also stops working at once when access is changed or the exit flow revokes it. The other product **must have a listener** that acts on these events. MarichiHR does not reach into other products to create or disable accounts. See [Webhooks](/integration/webhooks).

## Attendance from other systems (generic intake built)

Any system that knows when a person clocked in, whether a turnstile bridge or a point-of-sale shift screen, can send those times with `POST /api/v1/integration/punches`. The call needs a key with `attendance:write`, accepts up to 500 punches, reports skipped ones, and refuses days locked for payroll. See [REST API](/integration/rest-api#send-clock-ins-post-punches). Biometric terminals from ZKTeco, eSSL and Hikvision have their own direct path, described in [Time devices](/modules/time-devices).

This intake is **not specific to Marichi Pulse**. A Pulse link would need Pulse's own technical documents (which events to listen to, how Pulse names its staff, and how its accounts map to MarichiHR employee codes). A proposal for this link was written and the mentor's answers were received, but no Pulse code has been written.

## What is designed but not built

- **Marichi Pulse connector.** Candidate flows are: staff clock-ins and shift events from Pulse into MarichiHR attendance, a shared staff list, and sales figures into incentive inputs. None is built. The work waits on the Pulse team sharing the details above and on decisions about which side is the master record for each person.
- **CRM connector.** The idea is to use sales results for payroll inputs and incentive pay. MarichiHR has *payroll inputs* (one-off bonuses, commissions, overtime that go into a run after a different person approves them) and *incentive schemes*, and both can accept data today when a person enters it or when it is imported by CSV. There is no connector that pulls figures from a CRM automatically.
- **Event bus adapter.** MarichiHR sends signed webhooks. It has no direct link to message-bus products. If the group wants events on a shared bus, a small relay that receives webhooks and publishes to the bus would be the simplest start.
- **Talks for email.** See above.

## How to connect another Marichi product today

If another Marichi team wants to integrate with MarichiHR now, this is the shortest path, and it needs no change to MarichiHR:

1. Ask for an API key with the scopes you need, for a test company first (see [Sandbox](/operations/sandbox)).
2. Register a webhook for the events you care about and verify the signature.
3. Use employee code as your shared key, and the internal id for exact matching.
4. Send attendance with the punches call if you hold clock times.
5. If you need people to sign in once, run an OpenID Connect provider and have each company enter it under Single sign-on.

What needs work on the MarichiHR side is listed in [Limitations](/reference/limitations).
