---
title: Dashboard, approvals and tasks
description: The Home area of MarichiHR, covering the role-shaped dashboard, the approvals inbox, delegation and approval chains, tasks, sidebar counts and the notification bell.
order: 1
---

**In short.** Home is the first thing a signed-in person sees. It gathers what matters to *that* person today: their own clock-in, leave and pay; their team's attendance; what is waiting for their decision; and, for HR and payroll staff, company-wide numbers. Everything that needs a decision lands in a single **Approvals inbox**, and small follow-ups live in **Tasks**. The dashboard layout is personal: people rearrange the cards, hide the ones they do not want, and the choice is saved on the server for them.

## What the Home area contains

| Screen | Route in the web app | Purpose |
|---|---|---|
| Dashboard | `/dashboard` | Cards and key numbers shaped by role and by the apps the company has installed. |
| Approvals | `/approvals` | One inbox for everything waiting on the person, plus delegation, monitor and chain set-up. |
| Tasks | `/activities` | Dated to-dos for oneself, for a team, or (HR) for anyone. |
| Helpdesk | `/helpdesk` | Staff questions and tickets. See [Helpdesk](/modules/helpdesk). |
| Notification bell | in the header | In-app notification list and delivery preferences. |

Each of these reads from the MongoDB API in production. The dashboard and inbox are written once for the Mongo flavour (`dashboard.router.mongo.ts`, `inbox.mongo.ts`); the rules for who may see what are enforced on the server, not in the browser.

## The dashboard

`GET /api/v1/dashboard` returns up to four sections. A section is only included when the caller is allowed to see it **and** the company has the relevant app installed (see [Plans and apps](/architecture/plans-and-apps)).

| Section | Who gets it | What it holds |
|---|---|---|
| `self` | anyone with an employee record | Today's clock-in state, worked hours, the last seven days, month-to-date present days, leave balances and upcoming leave, open and overdue tasks, the next holidays, the latest released payslip. |
| `team` | managers (their direct reports) and HR (everyone) | Who is in, on leave, absent or not yet in today; who is off this week; holidays this week; the first items of the approvals inbox. |
| `company` | HR and system admins | Headcount, joiners this month, exits in progress, people who still have no way to sign in, headcount by department. |
| `payroll` | payroll admins and compliance officers | The cycle in flight, the last paid cycle, how many cycles are open, payroll inputs awaiting approval, expense claims awaiting finance. |

Some details worth knowing:

- **HR Business Partners** (an HR admin limited to certain departments, see [Employees](/modules/employees)) are not given the company-wide sections. They see the team section only for their scope and no `company` block.
- **Working days** in "days present this month" use the person's own working week and the holiday calendar that applies to them (country and work location), so a company that works six days counts Saturdays.
- **Team status** is computed from attendance records and approved leave: `in`, `on_leave`, `absent` or `not_in`. The card names at most ten people; the totals count everyone.
- The response is cached for three seconds per person (`shortCache`) so a refresh storm does not repeat the work, and any change made in the company clears that company's cache immediately. A person who approves something and reloads never sees the old number.

### Cards, key numbers and layout choices

The page is a 12-column grid of **cards**. The browser builds the list of cards a person is entitled to from the response above (for example `approvals`, `team_today`, `week_leave`, `headcount`, `setup`, `clock`, `hours`, `my_leave`, `my_tasks`, `my_pay`, `payroll_cycle`, `payroll_todo`) plus up to four **key number** tiles (`kpi_*`).

Three choices are open to every person, and each is saved per user on the server:

1. **Arrange.** Cards are dragged from anywhere on the card (no hold needed) using the open-source Swapy library. The grid is made of numbered *slots*, each with a size: key number, half-width or full-width. Any card can swap with any other card and takes the size of the slot it lands in. A card that lands in a small slot draws a compact tile with its main number instead of the full card, so a row never has holes.
2. **Choose cards.** A *Customize* button lists every card the person has; unticked ones are hidden.
3. **Reset.** Clearing the arrangement returns to the default order.

The saved shape is small:

```json
GET /api/v1/dashboard/layout
{ "success": true, "data": { "slots": { "slot-3": "approvals" }, "hidden": ["kpi_joined"] } }

PUT /api/v1/dashboard/layout
{ "slots": { "slot-3": "approvals" }, "hidden": ["kpi_joined"] }
```

`slots: null` resets the arrangement. Each field is saved on its own, so sending only `hidden` leaves the arrangement unchanged. The request is validated strictly: slot ids look like `slot-12`, card ids are short lowercase tokens, and at most 40 of each are accepted. Layouts are stored in the `dashboard_layouts` collection keyed by user id, so they follow the person to any device. A card id that no longer exists for the person (a role change, an app uninstalled) simply leaves its slot to the next card.

> **Note:** Touch dragging on a phone has not been tried on real devices. On small screens the layout stacks, but rearranging is designed for a pointer.

## The approvals inbox

Before the inbox existed, each screen asked its own module "what is waiting for me?". Now `GET /api/v1/approvals/inbox` gathers everything in one server call, and `/approvals/inbox/count` returns only the total. The result is cached for three seconds.

Each item in the response says **which existing endpoint approves or rejects it** (`approve.path`, `reject.path`, whether a note is required, and the name of the note field). The browser page therefore contains no per-type code: it simply calls the path it was given.

### What the inbox gathers

| Group | Items | Decided where |
|---|---|---|
| **Time** | Leave requests, attendance fixes (regularisation), overtime, extra-leave requests, timesheet weeks | Inline in the inbox |
| **Money** | Pre-approvals, expense claims (manager step, then finance step) | Inline |
| **People** | Probation confirmations, exit clearances | A counted line that opens its own page |
| **Review** | Policy exceptions (inline); flagged clock-in checks, face photos awaiting approval, terminal punches that could not be recorded, helpdesk tickets to answer | Counted lines that open their page |
| **Payroll** (counted, group Money) | Runs waiting for first approval, runs waiting for second approval, payroll inputs to approve, and the system-admin sign-off above the company threshold | The payroll pages |

Rules that shape what a person sees:

- **Never your own request.** Items raised by the viewer are filtered out (`notMine`). This matches the server-side check on the decision itself.
- **Managers see their team; HR sees everyone.** A manager's items come from their reports; HR admins and system admins see all pending leave, fixes and overtime in the company.
- **Apps and plan features gate items.** Leave items need the Leave app; attendance fixes and overtime need Attendance; timesheets, confirmations, clock-in checks, terminals and helpdesk need their plan feature. A company without the app never sees the line.
- **Chain items come first.** If a request runs through an approval chain, the chain knows the step ("Step 2 of 3"), so chain items win over the plain lists when both describe the same request.
- Items are sorted by age (oldest first) and capped at 200.

### Approve, reject, bulk

Approving a chained request posts `POST /api/v1/approvals/<type>/<id>/approve` (type is one of `leave`, `regularisation`, `overtime`, `pre_approval`, `policy_exception`). Rejection requires a comment of at least one character. Leave items can also be *sent back* with a note. A leave request that exceeds the balance shows the number of days beyond it, and the approver chooses whether those days are paid or unpaid.

**Bulk approve.** Items that approve with a single click (no note needed, no paid/unpaid choice) show a checkbox, and "Approve N" decides them one after another. Items that need a decision stay out of the bulk selection.

**Override.** HR can force a decision on a chained request with `POST /approvals/<type>/<id>/override`, giving a reason of at least two characters. It is recorded in the [audit log](/security/audit-log) as `APPROVAL_OVERRIDDEN`, and HR can never override their own request.

### Approval chains

HR can define chains for leave, attendance fixes, overtime, pre-approvals and policy exceptions (Approvals › Set up chains, `GET/POST/PATCH /approvals/chains`). A chain has:

- a priority (lowest wins), a name, an active flag;
- for leave, optional leave-type filters and a *minimum days* threshold (for example "three days or more goes to HR as well");
- one to five **levels**, each one of: the employee's direct manager, the manager's manager, HR, or a named person.

```mermaid
flowchart LR
  R[Request raised] --> C{Chain matches?}
  C -- no --> M[Direct manager or HR approves once]
  C -- yes --> L1[Level 1 pending]
  L1 -- approved --> L2[Level 2 pending]
  L1 -- rejected --> X[Rest skipped, request rejected]
  L2 -- approved --> D[Request approved]
```

When a request is raised, its steps are created: the first is `pending`, the rest `waiting`. Whoever may act on the pending step approves (the next step opens and its approvers are notified) or rejects (the remaining steps are skipped). Two safeguards matter: a step is "claimed" atomically, so if two people click at once the second gets a 409 "Someone else just acted"; and if an employee has no manager, a manager level falls to HR so the request never gets stuck. A chain cannot use the manager level twice.

### Delegation

A person going on leave hands their approvals to someone else for a date range (`POST /approvals/delegations`, ended early with `.../:id/end`). HR can set one up for anybody. While it is active, the delegate sees the delegator's items and may act on them; the audit log records `onBehalfOf`. The delegate is notified (`approval.delegated`) and an approver's delegates are also told when a request is waiting. You cannot delegate to yourself, and the end date cannot precede the start date.

### Monitor and payroll sign-off tabs

HR also gets a **Monitor** tab (`GET /approvals/monitor`) showing every pending step in the company, who it is waiting for, and for how long. System admins get a **Payroll sign-off** tab for runs above the company's sign-off threshold (see [Payroll overview](/payroll/overview)).

> **Not built yet:** Profile-change and onboarding requests, bank-detail checks and appraisals are decided on their own pages and are not part of the inbox yet.

## Tasks

Tasks are dated to-dos (`/api/v1/activities`). Who can make one for whom is checked on the server:

| Maker | May assign to |
|---|---|
| Any employee | themselves |
| A manager | themselves and anyone in their reporting subtree (direct and indirect reports) |
| HR or system admin | anyone in the company |

Every task needs a title (2 to 140 characters), a type from the company's task types, and a **due date**. It may also be *about* a record: an employee, a leave request, a contract or an attendance fix. The link is only accepted if the maker is allowed to see that record; otherwise the answer is 404, so existence is never revealed. Only these four record types can be linked.

The assignee is notified (`task.assigned`) with a link. Completing a task is only possible for its assignee and needs a short note. **Cancelling** a task is limited to the person who made it; an *automatic* task (made by the system, such as a follow-up for a flagged clock-in) can be dismissed by the person it is for, or by HR. `GET /activities/mine` lists what is assigned to me, and `GET /activities/created` lists what I made for others, each task carrying `canCancel`, who made it and a link to its record.

The same record-linked mechanism powers **chatter**: comments on a record, with HR-only internal notes. Chatter on a record type the server cannot resolve is visible to HR only.

## Sidebar counts

`GET /api/v1/dashboard/counts` returns four numbers that drive the badges in the sidebar: approvals waiting (the inbox total), open tasks, unread announcements and policies awaiting acceptance. It is cached for three seconds and every number fails soft, so one slow module never blanks the sidebar.

## The notification bell

Notifications are rows in the `notifications` collection, written by `notify()` (see [Notifications](/architecture/notifications)). The bell calls `GET /api/v1/notifications` (latest 30 by default, up to 100, with an unread count), and people mark one read (`POST /notifications/:id/read`) or all read (`POST /notifications/read-all`). Notifications are always scoped to company *and* user.

Delivery beyond the bell is a personal choice per **category**: Approvals and requests, Pay, Goals and reviews, People and records, Policies, Workplace, and Reminders and other alerts. Per category a person can switch email, WhatsApp and push on or off. **Pay and Policies are mandatory** for email and push; WhatsApp is always the person's own opt-in (nobody is messaged before they tick consent). A channel only appears when the server offers it *and* the company has switched it on. The web app fetches the bell list itself; the Mongo API does not run a Socket.io live channel.

Home-area events that notify: a request waiting for an approver (`approval.waiting`), a delegation (`approval.delegated`), a decision to the requester, a new task (`task.assigned`) and helpdesk events. Email notifications are HTML with an "Open in MarichiHR" button.

## Jobs that serve this area

The scheduler is described in [Events and jobs](/architecture/events-and-jobs). The jobs that feed Home are:

- `leave-sla-escalation` (hourly, at 15 past) escalates leave approvals that are past their 24-hour deadline.
- `leave-attendance-check` (nightly) turns "approved leave on a day the person clocked in" into an automatic task for the manager, one of the system-made tasks described above.
- `helpdesk-maintenance` (hourly) closes resolved tickets and flags overdue ones, which feeds the Helpdesk line of the inbox.
- `request-reminders` reminds people about *profile requests* the day before they are due and weekly while overdue; it does not nudge approvers.

## Limits

- The inbox is capped at 200 items and is read-only for the counted lines; those are decided on their own pages.
- Dashboard numbers can lag the database by up to three seconds (and by a little more when several API servers run, because each keeps its own short cache).
- The dashboard's working-day count and the reports service assume the company's working week as stored, but the holiday month view still greys Saturdays whatever the working week.
- Drag-and-drop on touch screens is untried on real phones.
