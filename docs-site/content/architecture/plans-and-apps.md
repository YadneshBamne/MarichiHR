---
title: Plans and apps
description: How a company's plan, add-ons and installed apps decide which parts of MarichiHR exist for it, how the server and the web app enforce this, and what is not built (billing).
order: 7
---

**In short.** Not every company gets every feature. A company has a **plan** (Payroll only, Starter, Growth or Enterprise), optional **add-ons**, and a set of **installed apps** (leave, attendance, payroll, expenses, exits). The server refuses requests for anything the company does not have, and the web app hides the matching menu items. Only MarichiHR staff can change a company's plan. Billing itself is not built.

## Three ideas: features, apps and plans

**Features** are the units that are sold. They are listed in one catalogue, `plans.catalog.ts`. There are 21, for example `payroll`, `leave`, `attendance`, `expenses`, `pms` (performance goals), `pmsAdvanced`, `geomark` (face and location check-in), `api`, `sso`, `assistant`.

**Apps** are the big installable modules. There are five: `leave`, `attendance`, `payroll` (which includes salary, compensation and tax), `expenses` and `exits`. Some features switch an app on (the `payroll` feature allows the payroll app). Other features, such as helpdesk or recruitment, have no app: they exist whenever the plan includes them.

**Plans** are bundles of features:

| Plan | Features it includes |
|---|---|
| **Payroll only** | `payroll` and nothing else |
| **Starter** | payroll, leave, self-onboarding, exits, helpdesk |
| **Growth** (the default for new sign-ups) | Starter, plus attendance, overtime/permissions/geo-fencing, confirmation workflow |
| **Enterprise** | Growth, plus expenses, performance (basic and advanced), face and location check-in, API and webhooks, single sign-on, multi-company, timesheets, AI assistant |

Four features are in no plan and can only be bought as **add-ons** on top of any plan: `recruitment`, `alumni`, `biometricDevices` (fingerprint/face terminals) and `gpsTracking`. In fact any feature that a plan does not include can be added as an add-on.

A company's **entitlements** are computed by one function: the plan's features plus its add-ons, and from those the list of allowed apps. The result is returned with the company record (`GET /company`) so both server and browser use the same answer.

```mermaid
flowchart LR
    P[Plan] --> E[Entitlements]
    A[Add-ons] --> E
    E --> F[Allowed features]
    E --> AP[Allowed apps]
    AP --> I[Installed apps chosen by the company]
```

> **Note:** Companies created before plans existed have no plan recorded. They are treated as Enterprise, so nothing was taken away from them. An unknown plan name falls back to Growth.

## Installing and removing apps

Allowed is not the same as installed. A company's System admin chooses which of the allowed apps to install in Settings (and during onboarding). The list is stored on the company as `modules`.

- `PUT /api/v1/company/modules` (System admin only) sets the list. Asking for an app the plan does not include is refused with `403 NOT_IN_PLAN`.
- An app cannot be switched off while there is live work in it (for example a payroll run in progress); the answer is `409 APP_HAS_LIVE_WORK`, with a plain explanation.
- Switching leave on credits the leave balances that are due.
- Every change writes an audit entry, `APPS_CHANGED`.

## How the server enforces it

Two small middleware functions in `middleware/module.middleware` guard routes. They are mounted in `app.ts` in front of the routers.

**`requireModule('payroll')`** checks the company's *installed apps*. If the app is missing the request is refused with `403 MODULE_DISABLED` and the message "The payroll app is not installed for your company". It guards the routers of leave, attendance, salary, payroll, tax, incentives, salary revisions, compensation reviews, expenses and exits. A few paths stay open on purpose: for example `/leave/contracts`, because contracts are used by payroll even when the leave app is off.

**`requireFeature('recruitment')`** checks the company's *entitlements* (plan plus add-ons). If the feature is missing the answer is `403 NOT_IN_PLAN`. Features guarded this way today are: `alumni`, `api` (API keys, webhooks, deliveries and the `/integration` endpoints), `assistant`, `biometricDevices`, `confirmation`, `geomark`, `gpsTracking`, `helpdesk`, `pms`, `pmsAdvanced`, `recruitment`, `sso` and `timesheets`.

Both read the company's plan, add-ons and modules from a small in-memory cache that lasts 60 seconds, and the cache entry is cleared as soon as the plan or the apps change on that server. With several API servers, another server could take up to a minute to notice.

Scheduled jobs also respect apps: a job such as `leave-accrual` only runs for companies that have the leave app installed. See [Events and jobs](/architecture/events-and-jobs).

> **Important:** Hiding something in the web app is a convenience, not a security measure. The server check is the real gate, and it applies to anyone calling the API directly, including with an API key.

## How the web app hides what a plan lacks

The company record the browser loads contains `modules` and `entitlements.features`. The menu is defined in `lib/nav.ts`. Each menu item may carry:

- `roles`: who may see it (see [Roles and permissions](/security/roles-and-permissions)),
- `app`: hidden unless that app is installed,
- `feature`: hidden unless the plan includes that feature.

One function, `canSee`, applies all three, plus the company's own list of hidden pages. Routes use the same checks, and dashboard widgets and queries check `hasApp()` so they do not call endpoints the company does not have. While the company record is still loading, nothing is hidden, so the menu does not flicker. See [Frontend](/architecture/frontend).

## Who may change a plan

**Only MarichiHR (the operator), not the customer.** The route `PUT /api/v1/company/plan` exists, but in production it always answers `403 PLAN_MANAGED_BY_MARICHI` ("Your plan is changed by MarichiHR"). The only way to turn it on is the environment variable `PLAN_SELF_CHANGE=true`, and even then it is ignored when `NODE_ENV` is `production`; it exists so automated tests can change plans.

The operator changes a plan with a script run against the database:

```
node -r dotenv/config -r ts-node/register/transpile-only scripts/set-plan.ts <slug> <plan> [addon,addon] [--dry]
```

`--dry` shows what would change without writing. When a plan changes, apps that the new plan no longer allows are switched off, and a `PLAN_CHANGED` audit entry records the old and new plan and add-ons. The customer sees the plan in Settings > Plan, but cannot change it there (the server refuses the change).

## Not built yet

> **Not built yet:** Billing. There are no invoices generated by the system, no payment collection, no usage metering and no self-service upgrade. A plan is a commercial agreement recorded by the operator. The 21 features are all marked `live` in the catalogue; the catalogue can also mark a feature `planned` (sold but not built, shown as "coming soon"), and none is in that state now.

## Limits

- Plans are per company, not per user. A feature is on for everyone in the company who has the right role.
- Add-ons are free text from the catalogue; there is no price attached in the code.
- Turning a feature off does not delete data. The data stays, and the screens and endpoints stop answering until it is switched on again.
