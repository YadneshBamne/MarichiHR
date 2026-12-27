---
title: Timesheets
description: How people log hours by project and task, send a week for approval, and how managers and HR approve, reject and reopen it.
order: 6
---

**In short.** Timesheets let people record the hours they worked on each project, one Monday-to-Sunday week at a time. They send the week to their manager, who approves it or sends it back with a note. HR can reopen an approved week if it must be corrected, and can run a report of approved hours by project and person. It is a separate app from [Attendance](/modules/attendance): attendance records *when* someone was at work, timesheets record *what* they worked on.

## What it is for

Some companies need to know where time goes: a consultancy that bills clients by project, a team that tracks internal projects, an organisation that reports hours to a funder. Timesheets give them a simple, auditable way to collect that. They do not replace attendance and they do not change pay. Nothing in the payroll engine reads a timesheet.

The module is built only on the MongoDB API (the production system). Its code is a single router, `apps/api/src/modules/timesheets/timesheets.mongo.router.ts`, mounted under `/api/v1/timesheets`. It is a plan feature called `timesheets`, included in the Enterprise plan and available as an add-on to any other plan (see [Plans and apps](/architecture/plans-and-apps)). If a company's plan does not include it, every route answers a "not in your plan" error and the menu item is hidden.

## Who uses it

| Role | What they can do |
|---|---|
| Any employee | Fill in their own week, submit it, take it back while it is still waiting, see the result. |
| Manager | See the submitted weeks of their **direct reports**, approve or reject them. |
| HR admin, System admin | Manage projects, see and decide everyone's submitted weeks, reopen approved weeks, run the project report. |

Two rules apply to everyone: you cannot approve your own timesheet, and you cannot reopen your own timesheet. A person without an employee record (for example a login that was created only for finance) cannot use Timesheets at all; they get a clear "Timesheets are for employees" refusal.

## The main records

There are two collections.

**Projects** (`ts_projects`) are the things hours are logged against. Each has a short **code** (2 to 20 letters, digits, dot, dash or underscore, stored in capitals and unique within the company), a **name**, a **billable** flag and an **active** flag. Only HR admins and system admins create or change projects. A project is archived by setting `active` to false, never deleted, so old weeks still show its code.

**Weeks** (`ts_weeks`) hold one document per person per week. The week's `weekStart` is a Monday written `YYYY-MM-DD`. The hours are embedded in the same document as a list of **entries**, so a week is read and written in one operation. Each entry has:

- `date`: a day inside that week,
- `projectId`: one of the company's projects,
- `task`: free text up to 120 characters (may be empty),
- `hours`: between 0.25 and 24, in quarter-hour steps,
- `note`: an optional comment up to 300 characters.

A week also carries a `status`, who decided it and when, and a `note` (the reason when a manager sends it back).

## The life of a week

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> submitted: person submits
    submitted --> draft: person takes it back
    submitted --> approved: manager or HR approves
    submitted --> rejected: manager or HR sends back
    rejected --> submitted: person fixes and resubmits
    approved --> draft: HR reopens
```

A week that does not exist yet is simply shown as an empty draft; the document is created the first time the person saves it.

### 1. Fill in the week

`GET /timesheets/week?start=<monday>` returns the person's week together with a list of `leaveDays`. `PUT /timesheets/week` saves the whole list of entries for that week (the client sends the complete list each time; the server replaces the previous one and keeps the status at `draft`). Only draft and rejected weeks can be saved. Submitted and approved weeks are read-only and a save answers 409.

The server checks every save:

- the date given must be a real Monday (`A week starts on a Monday`);
- every entry's date must fall inside that week;
- hours on one day, added up across entries, must not exceed 24;
- hours must be in quarters (0.25, 0.5, 0.75, 1 ...);
- the person must not log hours on a day of **approved full-day leave**. Half-day leave and hourly leave still leave time to log, so only whole-day leave blocks the day. The error is `ON_LEAVE` and names the days;
- new lines must use an **active** project. If a project was archived after the person already logged hours on it, the lines already saved stay valid (so a week is never made impossible to save by an archive), but a brand-new line on that project is refused.

At most 200 entries fit in a week.

### 2. Submit

`POST /timesheets/week/submit` moves a draft or rejected week to `submitted`. It needs at least one entry ("Nothing to submit: add hours first"). The state change is a single conditional update (it only succeeds if the week is still draft or rejected), so two quick clicks cannot submit twice. The audit log records `TS_WEEK_SUBMITTED`.

The approvers are told. The person's manager gets a notification; if the person has no active manager, the notification goes to all HR admins and system admins instead. The submitter is never notified of their own submission.

### 3. Take it back

While nobody has decided, the person can change their mind: `POST /timesheets/week/withdraw` moves the week from `submitted` back to `draft` and tells the approvers that it is a draft again and will return when re-sent. Once a decision exists, this is no longer possible.

### 4. Approve or send back

`GET /timesheets/approvals` lists submitted weeks, oldest first (at most 200). A manager sees only the weeks of people who report directly to them and who are active. HR admins and system admins see everyone's. The caller's own week is never in the list.

`POST /timesheets/weeks/:id/decide` takes `{ approve: true|false, note? }`. The rules:

- the week must be in the approver's scope, otherwise it is a 404 (the server does not reveal that it exists);
- approving your own week is refused (403);
- rejecting requires a note: "Say what needs changing";
- the update only applies if the week is still `submitted`; if someone else decided it a moment earlier, the second approver gets a 409 "Someone else just acted on this timesheet".

The decision is audited (`TS_WEEK_APPROVED` or `TS_WEEK_REJECTED`), and the person is notified with the manager's note if there is one.

### 5. Reopen (HR only)

An approved week is final for ordinary users. If a mistake is found later, an HR admin or system admin can call `POST /timesheets/weeks/:id/reopen` with an optional note. The week returns to `draft`, the decision is cleared, the person is told "HR reopened your timesheet" and must send it again for approval. Reopening your own week is refused, and only an *approved* week can be reopened. `GET /timesheets/weeks?status=approved` lets HR find candidates; by default it looks at the last eight weeks, and `from` and `to` widen the range (at most 300 rows).

## The project report

`GET /timesheets/report?from=&to=` (HR admins and system admins) returns **approved** hours only, grouped by project and person, for a date range. It reads the entries by their own date, so a week that straddles the end of the range contributes only the days inside it. Each row has the project code and name, whether it is billable, the person and the hours. Draft, submitted and rejected hours never appear, so the report always reflects decisions that were actually made.

## Notifications

All are in-app and, by each person's notification settings, email or other channels (see [Notifications](/architecture/notifications)). They link to the Timesheets page. A failed notification never fails the request.

| Type | Sent to | When |
|---|---|---|
| `timesheet.submitted` | Manager (or HR if none) | A week is submitted |
| `timesheet.withdrawn` | Manager (or HR if none) | The person takes a submitted week back |
| `timesheet.approved` | The person | A week is approved |
| `timesheet.rejected` | The person | A week is sent back, with the note |
| `timesheet.reopened` | The person | HR reopens an approved week |

Pending timesheets also appear in the approver's inbox on the dashboard (see [Dashboard and approvals](/modules/dashboard-and-approvals)), so a manager does not have to remember to open the page.

## Audit trail

Every state change writes an audit entry: `TS_PROJECT_CREATED`, `TS_PROJECT_UPDATED`, `TS_WEEK_SUBMITTED`, `TS_WEEK_WITHDRAWN`, `TS_WEEK_APPROVED`, `TS_WEEK_REJECTED` and `TS_WEEK_REOPENED`. See [Audit log](/security/audit-log). Saving a draft is deliberately not audited, because a draft has no effect on anyone else.

## Jobs

There is no scheduled job for Timesheets. Nothing is reminded automatically (for example, no "you have not submitted last week" nudge) and no week is closed automatically.

## API areas

All under `/api/v1/timesheets`, all behind sign-in and the `timesheets` plan feature:

| Prefix | Purpose |
|---|---|
| `/projects` | List (everyone), create and update (HR) |
| `/week`, `/week/submit`, `/week/withdraw` | The caller's own week |
| `/approvals`, `/weeks/:id/decide` | Approver queue and decision |
| `/weeks`, `/weeks/:id/reopen` | HR search and reopen |
| `/report` | Approved hours by project and person |

Request bodies are validated with strict schemas: unknown fields are refused, so a client cannot slip extra data into a stored week. Every query includes the company id, so one company can never read another company's weeks (see [Multi-tenancy](/architecture/multi-tenancy)).

## Limits

> **Not built yet:** billing rates, invoices and a billing export. The plan catalogue describes the feature as "hours by project and task, approval, billing export", but only the project report exists. The `billable` flag is recorded and shown in the report; no money is calculated.

- The week is always Monday to Sunday, whatever the company's own working week is.
- There is no timer, no copy-last-week shortcut on the server, and no overtime or target-hours check against the attendance record.
- There is no automatic reminder and no deadline: a week can be submitted at any time, even months later.
- Approval is a single step by the manager (or HR). It does not use the configurable approval chains that leave has.
- Timesheets do not feed payroll, leave or attendance.
