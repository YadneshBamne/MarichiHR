---
title: Leave
description: How leave types, balances, accrual, requests, approvals, cancellation, year end, blackouts, optional holidays and leave liability work, and how leave affects attendance and payroll.
order: 3
---

**In short.** The Leave app lets each company define its own kinds of leave, credits days automatically, lets people apply, routes the request to the right approver, and keeps balances correct through approval, cancellation and year end. It is careful in the places where mistakes are expensive: two requests cannot cover the same day, days beyond the balance are a conscious decision by the approver, a statutory leave type cannot be configured below the legal minimum, and approved leave flows into attendance and payroll without anyone retyping it.

Leave is an **installable app** (see [Plans and apps](/architecture/plans-and-apps)): a company that has not installed it gets a 403 `MODULE_DISABLED` from every `/api/v1/leave` route, apart from contracts, which belong to core employment records. On the MongoDB API the leave service runs through the Prisma-compatible client described in [Two database modes](/architecture/two-database-modes), so the rules below are the same code for both databases.

## Concepts

| Concept | Meaning |
|---|---|
| **Leave type** | A named kind of leave (annual, sick, maternity, unpaid and so on) with its own rules. Identified by a stable `code`. |
| **Balance** | One row per person and leave type: `balanceDays` (granted), `usedDays`, `pendingDays` (requested, not yet decided), plus encashed and lapsed totals. **Available = balance − used − pending.** |
| **Allocation** | A dated credit of days (an accrual, a yearly lump sum, an approved extra-leave request, or a manual grant by HR) with a reason. The history behind a balance. |
| **Request** | A person's application for dates, with status `pending`, `approved`, `rejected`, `cancelled`, `returned` or `resubmitted`. |
| **Blackout** | A date range when leave cannot be taken, optionally for certain leave types or departments. |

## Configuring leave types

HR (permission `leave:configure`) manages types at `/api/v1/leave/types`. Every field is whitelisted; a request body is never copied straight into the database.

| Setting | Effect |
|---|---|
| `category` | annual, sick, casual, maternity, paternity, bereavement, compensatory, unpaid or other. |
| `isPaid` | An unpaid type turns every day into leave without pay for payroll. |
| `accrualType`, `accrualAmount`, `accrualDayOfMonth` | `monthly_prorate` (that many days each month), `annual_lumpsum` (that many days a year) or `manual` (only HR grants). An accruing type needs an amount above zero. |
| `tenureSlabs` | Up to 10 steps ("from 5 years of service, 24 days") so entitlement grows with service. |
| `carryForward`, `carryForwardMax`, `carryForwardExpiryMonths` | Whether and how much unused leave rolls into the next year, and how long it lives. |
| `encashable`, `encashMaxDays` | Whether unused days can be paid out at year end, and the cap. |
| `allowNegative`, `allowOverBalance` | See "Beyond the balance" below. |
| `halfDayAllowed`, `hourlyAllowed`, `leaveUnit` | Half days (first or second half) and hourly leave. |
| `attachmentRequiredAfterDays` | A certificate is required when the request is longer than this many days. |
| `isStatutory`, `statutoryCountry` | Marks legally defined leave. |

**Statutory floors.** For statutory maternity and paternity leave the product knows each supported country's legal minimum (Zambia: 98 days maternity and 5 days paternity; India: 182 days maternity; Kenya: 90 and 14 days; Nigeria: 84 days maternity), cites the law in the error message, and **refuses to save a type below the floor**. When a company sets its country, statutory types below that floor are raised to it. The figures are held in code and should be confirmed with a local adviser.

> **Note:** The settings `approvalLevels`, `requiresHrForStatutory` and `sandwichRule` exist on the leave type and can be saved, but no code reads them yet. They are placeholders. Approval routing is controlled by [approval chains](/modules/dashboard-and-approvals), and weekends and holidays inside a request are never counted as leave days.

## Accrual and balances

Credits come from `creditLeave`, which is **idempotent**: it can run daily, on joining, or by hand (`POST /leave/accrual/run`) without crediting anything twice, because each credit is keyed by person, type and month (or year).

- **Monthly accrual** gives the type's days once per person and calendar month. Tenure slabs are honoured.
- **Annual lump sum** gives the yearly days once per person and leave year. A person who joins mid-year gets the months left, counting the joining month, rounded to half days (for example 10 of 12 months of a 24-day entitlement gives 20 days). The leave year follows the company's **fiscal-year start month**.
- A company that already existed last leave year gets this year's lump sums only **after** last year's year-end run has closed the old balances, so new credit is never lapsed by mistake.
- People who have left are skipped, as are people whose joining date is in the future.

HR can also **adjust** a balance by hand (`POST /leave/admin/balances/:employeeId/adjust`): a non-zero number of whole or half days up to 366, with a mandatory reason of at least three characters, written to the history. Employees can ask for extra days (`POST /leave/allocation-requests`); the approver decides how many to grant, and the request is "claimed" atomically so two approvers can never both credit it.

## Applying for leave

`POST /api/v1/leave/requests` takes a leave type, start and end date, optional half-day markers, a reason, an optional hourly duration and an optional attachment (a document already in the person's own documents, for example a medical certificate). The service checks, in this order:

```mermaid
flowchart TD
  A[Apply] --> B{Dates valid and before last working day?}
  B -- no --> X[Refused]
  B -- yes --> C{Within 30 days back?}
  C -- no --> X
  C -- yes --> D{Overlaps own leave?}
  D -- yes --> X
  D -- no --> E{In a blackout?}
  E -- yes --> X
  E -- no --> F[Count working days]
  F --> G{Enough balance or over-balance allowed?}
  G -- no --> X
  G -- yes --> H[Certificate attached if required?]
  H --> I[Create request, reserve days, start approval]
```

- **Valid dates and last day.** Start cannot be after end. A person who is leaving cannot take leave beyond their last working day.
- **Back-dating.** Employees can apply up to **30 days back**. HR and system admins are exempt; for an earlier date an employee asks HR to add it.
- **Overlap.** A person cannot hold two pending or approved requests for the same day (409, `LEAVE_OVERLAP`). The exceptions are a morning half day plus an afternoon half day on one date, and two hourly requests on one date.
- **Blackouts.** A request that touches a blackout period for that leave type or department is refused, with the period's name in the message.
- **Counting days.** Only the person's **own working days** count: their working week (see [Attendance](/modules/attendance)), minus public holidays that apply to their country and work location, minus any **optional holiday** they picked. Half days count 0.5; a one-day request with both halves is 0.5, not 0. Hourly leave is for one day, needs a type that allows it, accepts 0.5 to 12 hours in half-hour steps, and counts as hours ÷ 8 of a day. A request with no working day in the range is refused.
- **Teammates already off** are returned as a heads-up (`overlaps`) for the person and approver. It never blocks.

### Beyond the balance

For a paid type, if the days requested exceed what is available:

- if the type allows over-balance, the request is created with a **shortfall** shown to the approver, who approves the extra days as **paid** (the balance goes negative and HR is notified to top it up if appropriate) or **unpaid** (those days become leave without pay for payroll);
- if the type allows negative balances, no check is made;
- otherwise the request is refused with the available and requested amounts.

## Approval

A new request creates an approval step for the person's direct manager with a **24-hour deadline**, and starts any matching [approval chain](/modules/dashboard-and-approvals). The approver can **approve**, **reject** (a reason is required), or **send back** with a note (`POST /leave/requests/:id/return`): sending back releases the reserved days, marks the request `returned`, and the person edits and resubmits it (`/resubmit`), after which the old one is marked `resubmitted`.

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> approved: final approval
  pending --> rejected: reject with reason
  pending --> returned: send back
  returned --> resubmitted: person resubmits
  pending --> cancelled: person cancels
  approved --> cancelled: cancel
```

On approval the pending days move to used. Nobody approves their own request (see [Roles and permissions](/security/roles-and-permissions)). The event `leave.request.approved` then tells the employee, and **deletes any absence the nightly job had marked for those days** (only system-made, unlocked ones).

**Escalation.** The hourly `leave-sla-escalation` job finds a pending request whose 24-hour deadline has passed and which has not been escalated, claims it atomically (so it escalates once) and notifies HR and the skip-level manager ("Leave approval overdue").

## Cancelling

- A person can cancel their own **pending** request at any time; the reserved days go back.
- A person can cancel their own **approved** leave only if it **starts more than 2 days from now**. If it starts sooner, or has started, the system answers 409 `MANAGER_MUST_CANCEL`, tells the manager, and the manager (or HR) cancels it with the same call; the employee is told it was cancelled and the days go back.
- A manager or HR cancelling someone else's leave must be someone who could approve that person's requests.

## Blackouts and optional holidays

HR creates **blackouts** (`/leave/blackouts`): a name, a date range, and optionally the leave types and departments they apply to. Everyone can read them so the apply screen can warn early.

**Optional holidays** (`/api/v1/holidays/optional`, MongoDB API) let a person choose a limited number of extra holidays from their holiday calendar. Each calendar has a yearly **quota** (default two; zero means nobody can pick) that HR sets. A person picks and unpicks until the day before the holiday; a pick is refused if they already have leave that day or the quota is used. A pick is a day off for that person only: it is honoured when counting leave days, in the calendar and in absent marking.

## Year end

The leave year starts on the company's fiscal-year start month. For each active person and paid leave type, what is left (balance − used − pending) is processed in this order: **carried forward** up to the type's limit (nothing if the type does not carry forward), then **encashed** from the remainder up to the encashment cap, then **lapsed**. Pending days stay reserved, a negative balance carries forward as it is, and credits already given for the new year are set aside so they are never carried, encashed or lapsed.

HR can preview (`GET /leave/year-end`), run (`POST /leave/year-end/run`) or roll back (`POST /leave/year-end/:id/rollback`). The run records exactly what it changed, so a rollback subtracts exactly that and keeps leave taken since; only the **latest** run can be rolled back, once. A run cannot be repeated for the same year (409), and a company that started after the year end has nothing to close. The nightly `leave-year-end` job runs it automatically on the first day of the new year. If days were encashed, payroll admins and HR are notified to add them to the pay run. `carry-forward-expiry` then lapses carried days that were not used within the type's expiry window.

## Leave liability

The `leave_liability` report (payroll admins and compliance officers) multiplies each person's available days on encashable types by a daily rate of **monthly wage ÷ 30**, per person and department. It needs a running contract for the person; without one the rate is blank. See [Reports](/modules/reports).

## How leave affects other modules

- **Attendance.** Approved leave appears in the attendance calendar and Team Today as `on_leave`; absent marking skips it. If someone **clocks in on a day of approved leave**, the nightly `leave-attendance-check` job creates a task for the manager to correct one or the other (looking back 7 days, once per request and day).
- **Payroll.** Unpaid leave and the unpaid share of over-balance leave reduce paid days in the run; paid leave does not. The payroll engine reads `lwpDays` from each approved request. See [Payroll overview](/payroll/overview).
- **Calendar.** Managers and HR see a team leave calendar (`/leave/calendar/team`), and the Home dashboard shows who is off this week.

## Notifications

Approver told of a new request; employee told of approval, rejection, send-back, cancellation by a manager, and extra-leave decisions; manager told when approved leave is cancelled or cancellation is requested; HR told when leave is approved beyond the balance, of overdue approvals and of encashments. Recipients can adjust delivery under the *Approvals and requests* category (see [Notifications](/architecture/notifications)).

## Jobs

`leave-accrual` (02:00 UTC daily), `leave-year-end` (01:30), `carry-forward-expiry` (01:45), `leave-sla-escalation` (hourly at :15), `leave-attendance-check` (02:15). Each runs per company and only for companies that have the Leave app. See [Events and jobs](/architecture/events-and-jobs).

## API areas

`/api/v1/leave/types`, `/balances`, `/requests`, `/allocation-requests`, `/allocations`, `/blackouts`, `/overlap`, `/calendar/team`, `/year-end`, `/admin/balances`, `/accrual/run`, and `/api/v1/holidays/optional`.

## Limits

- Leave is counted in whole and half days; hourly leave exists for one day at a time.
- The same leave year, tenure and accrual rules apply to every country; only statutory floors are country-specific, and only for four countries.
- On the MongoDB API the per-company database lock used by Postgres around accrual is a no-op; duplicate credits are prevented by the idempotency keys instead.
