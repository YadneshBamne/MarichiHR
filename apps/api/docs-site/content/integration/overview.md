---
title: Integration overview
description: Every way another system can read from, write to, or be called by MarichiHR, and which one to choose for which job.
order: 1
---

**In short.** MarichiHR can be connected to other systems in eight ways: a REST API that other systems call with a key, signed webhooks that MarichiHR calls when something happens, automation rules, single sign-on, push from biometric terminals, journal push to accounting systems, outbound email and WhatsApp, and CSV imports and exports. Most of them are available now. The ones that are designed but not built are named in [Limitations](/reference/limitations). Only version 1 of the API exists.

## The eight ways in and out

Think of integration in two directions. *Inbound* means another system sends something to MarichiHR or reads from it. *Outbound* means MarichiHR sends something to another system.

```mermaid
flowchart LR
  subgraph Inbound
    A[Other systems with an API key] -->|REST| API
    T[Biometric terminals] -->|ADMS and Hikvision push| API
    P[Identity provider] -->|OpenID Connect| API
    C[CSV files] -->|Imports| API
  end
  API[MarichiHR API]
  subgraph Outbound
    API -->|Signed webhooks| W[Your endpoint]
    API -->|Journal push| E[Accounting system]
    API -->|Email and WhatsApp| M[Messaging providers]
    API -->|Exports| F[CSV, bank files, journals]
  end
```

| # | Mechanism | Direction | Who sets it up | Plan feature | Page |
|---|---|---|---|---|---|
| 1 | REST integration API with API keys | Inbound | A System admin makes a key | `api` | [REST API](/integration/rest-api) |
| 2 | Signed webhooks | Outbound | A System admin registers an address | `api` | [Webhooks](/integration/webhooks) |
| 3 | Automation rules | Internal, but can notify or create tasks | HR or System admin | none (open to all) | [Automation](/integration/automation) |
| 4 | Single sign-on (OpenID Connect) | Inbound (people sign in) | A System admin | `sso` | [SSO](/integration/sso) |
| 5 | Terminal push (ZKTeco, eSSL, Hikvision) | Inbound | HR registers each terminal | `biometricDevices` | [Time devices](/modules/time-devices) |
| 6 | Accounting push | Outbound | Payroll admin or System admin | payroll app | [Accounting export](/payroll/accounting-export) |
| 7 | Email, WhatsApp and text messages | Outbound | The platform operator, plus per-company settings | none | [External services](/integration/external-services) |
| 8 | CSV imports and exports, bank files | Both, by a person | HR or Payroll admin | none | [Employees](/modules/employees), [Payment files](/payroll/payment-methods-files) |

A *plan feature* is a switch that comes with a plan or is bought as an add-on. A company that lacks the feature gets a clear refusal (`403 NOT_IN_PLAN`). See [Plans and apps](/architecture/plans-and-apps).

## Which one should I choose?

The right choice depends on the job. This table covers the common ones.

| You want to... | Use | Why |
|---|---|---|
| Show the staff directory in an intranet or BI tool | REST API, `GET /employees` | Read-only, paged, work details only. No pay or bank data is ever returned. |
| Create an account in another product when someone is hired | Webhook `employee.created` | You are told within seconds, and you do not have to poll. |
| Cut access in other products when someone leaves | Webhook `employee.archived` | Fired when the person is archived. Their MarichiHR login is switched off and their sessions revoked. |
| Feed a turnstile or custom device into attendance | REST API, `POST /punches` | Up to 500 punches per call, duplicates skipped and reported. |
| Use a ZKTeco, eSSL or Hikvision terminal | Terminal push | The terminal talks to MarichiHR directly. No code is needed on your side. |
| Let a time-off kiosk apply leave | REST API, `POST /leave` | The request goes to the manager like any other. |
| Send a message when a leave request is approved | Automation rule | No code and no server. The rule notifies people inside MarichiHR. |
| Call your own system when leave is approved | Webhook | A rule cannot call outside addresses. A webhook can. |
| Let staff sign in with the company's Microsoft, Okta or Google Workspace account | SSO | Standard OpenID Connect. |
| Post payroll to QuickBooks, Xero, Zoho Books or Sage | Accounting push | Posts the journal for a payroll run directly. |
| Post payroll to any other ledger | Journal download (CSV, JSON, XML, Tally) or a signed push to your address | Works with any system that can read a file or accept a signed request. |
| Pay salaries from your bank's portal | Bank file | Layouts for several banks plus ISO 20022. |

If two options both fit, prefer the one that needs the least code on your side. A webhook beats polling the API, because polling wastes your request quota and delays the news.

## How the pieces fit together

All the integration paths go through the same API process and the same rules as the web app. This is deliberate. A person added through the API gets the same validation, the same audit log entry and the same notifications as a person added by HR in the browser. The key's creator is recorded as the person who made the change. See [API security](/security/api-security) for how keys are stored and checked.

Events are the backbone of the outbound side. When something happens, such as leave approval, the service writes a record to a `domain_events` collection. A small in-process worker then picks up each pending event every five seconds and hands it to the built-in handlers (notifications, for example), then to the company's automation rules, then to its webhooks. Read [Events and jobs](/architecture/events-and-jobs) for the full picture.

```mermaid
sequenceDiagram
  participant S as Service
  participant D as domain_events
  participant P as Event pump
  participant H as Handlers
  participant R as Rules
  participant W as Webhooks
  S->>D: write event as pending
  P->>D: claim pending event
  P->>H: built in handlers
  P->>R: automation rules
  P->>W: signed deliveries
  P->>D: mark delivered
```

## Trying things safely: the sandbox

A separate test company exists for integration developers. It has made-up people, its own API key, and it never contacts anyone. Every night at 21:00 UTC it is put back to a saved copy, so whatever you tried, added or broke is gone by morning. A real company can never be reset by this job, because only a company whose address starts with `marichihr-sandbox` and that has a saved copy can be reset. The key is shared on request. See [Sandbox](/operations/sandbox), and the five-minute quick start in the [REST API](/integration/rest-api#quick-start-in-5-minutes) page.

## Versioning and stability promises

Here is what is true today, stated plainly.

- **Only version 1 exists.** Every path starts with `/api/v1`. There is no v2 and no deprecation policy has been exercised yet.
- **The integration API has a published description** in OpenAPI 3.1 at `/api/v1/docs/openapi.json`, and a field-by-field [API reference](/integration/api-reference) in this documentation, generated from that file. (The old address `/api/v1/docs` forwards to the reference.) A self-check fails when a route is missing from the description.
- **Our intention** is that v1 stays compatible: new optional fields, new events and new optional parameters may appear, and existing ones will not change meaning. Write your client to ignore fields it does not know. That is our intention, not a contractual guarantee, because the product is young and no one has yet tested a breaking-change process.
- **The rest of the API is not the integration API.** The web app uses many more endpoints under `/api/v1`. Those are for the app, authenticated with a person's login, and they can change when the app changes. Build integrations on the key-based `/api/v1/integration` calls, webhooks and the other mechanisms on this page.
- **Event names are stable identifiers.** The list of 24 events is the same list used by automation rules. Adding events is safe. Renaming one would be a breaking change and would be announced.

## What is not offered

To save you a search:

- No GraphQL and no gRPC. REST only.
- No SAML single sign-on (OpenID Connect only).
- No direct connector to a message bus such as Kafka. Webhooks are the outbound mechanism.
- No ready-made CRM or Marichi Pulse connector. See [Marichi ecosystem](/integration/marichi-ecosystem).
- No way to deactivate or delete a person through an API key yet. A person with a normal login can archive people in the app.
- No direct link to mobile-money payment services. Payroll can mark a person as paid by mobile money and export the details, but it does not send the payment.

## Where to go next

Start with the [REST API reference](/integration/rest-api) if you read data, [Webhooks](/integration/webhooks) if you want to be told about changes, and [External services](/integration/external-services) to see what MarichiHR itself depends on.
