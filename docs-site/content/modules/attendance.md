---
title: Attendance
description: How MarichiHR records working time, covering clock-in and out, attendance policies, shifts and rosters, missed-punch fixes, overtime, nightly absent marking, the working week, payroll locks and the Team Today view.
order: 4
---

**In short.** Attendance turns "who worked when" into records that payroll can trust. People clock in and out (from the web or phone, a QR code at the office, a biometric terminal, or with a selfie and location check), the rules in an **attendance policy** decide what counts as late, half day, full day or overtime, and a nightly job marks the days nobody accounted for. When payroll starts a period, the attendance for it is **locked** so the numbers cannot move under the pay run.

Attendance is an installable app (see [Plans and apps](/architecture/plans-and-apps)). The related modules are [Time devices, face check and tracking](/modules/time-devices) for hardware, selfie and GPS options, and [Leave](/modules/leave) for approved absences.

## Concepts

| Concept | Meaning |
|---|---|
| **Attendance record** | One row per person per business date: first check-in, last check-out, hours worked, status, minutes late or early, overtime, source and method. |
| **Session** | One clock-in to clock-out pair. A person may clock in and out several times a day; the record keeps the **first** check-in and adds up the closed sessions (`workedHours`), while `openSince` marks the session running now. |
| **Status** | `present`, `half_day`, `absent`, `on_leave`, `wfh`, `lwp` (leave without pay) and `week_off`/`holiday` for non-working days in the calendar. |
| **Source** | Where a record came from: the person (default), `system` (the nightly absent marking), `regularisation` (an approved fix), `device` (a terminal or integration). |
| **Policy** | The rules of the working day for a group of people. |
| **Shift** | A named pattern of start and end times, assignable to a person or placed on a roster. |

All dates are **business dates in the company's time zone** stored as UTC midnight, so a night worker's record belongs to the day the shift started (see [Data model](/architecture/data-model)).

## Clocking in and out

`POST /api/v1/attendance/clock-in` and `/clock-out` are the plain punches, and `GET /attendance/today` returns the running state. The timer is kept on the **server** (`openSince`), not in the browser, so a refresh, a second tab or a new sign-in resumes it, and the response includes `serverTime` so the browser can correct for a wrong device clock.

Checks at clock-in:

- **Employment.** After the person's last working day (an exit in progress), clocking in is refused (`EMPLOYMENT_ENDED`).
- **Already in.** An open session from today, or from the previous two days, blocks a second clock-in (an overnight shift stays on the day it started).
- **Locked.** A locked record refuses changes.
- **Method rules from the policy.** If the policy forbids web clock-in (`allowWeb: false`) a plain web punch is refused. If it requires geofencing, the punch must carry a work location and coordinates, unless it is a **QR scan** or a **biometric terminal**, which count as proof of place by themselves.
- **Geofence.** If the work location has coordinates and a radius, the punch must be inside it (great-circle distance), otherwise it is refused with the radius in the message.
- **QR.** HR can issue a QR token per office (`/attendance/locations/:id/qr`, rotatable). Scanning it clocks the person in at that office without needing GPS.
- **Proof required.** If the company has switched on clock-in with proof, the plain route answers `PROOF_REQUIRED` and the person must use the selfie-and-location flow described in [Time devices](/modules/time-devices).

On the first clock-in of the day the system computes **minutes late** (the policy's or shift's start time plus the grace period; flexible hours are never late). At clock-out it adds the session, then derives:

- **status** from the day's shift or policy: worked hours at or above the *full-day* hours is `present`, at or above the *half-day* hours or any hours at all is `half_day`;
- **overtime hours** above the overtime threshold, when the policy pays overtime;
- **early-out minutes** relative to the end time minus the grace;
- a **late/early penalty**: when the number of late or early instances in the month exceeds the policy's allowance, the day can cost a half day or a full day of pay (`half_day_lop` or `full_day_lop`) by downgrading the status;
- **comp-off**: when the policy enables it and the day was a weekly off or holiday, hours at the comp-off thresholds credit half or one day of a *Comp off* leave type (the balance moves by the change, so repeated clock-outs never double-count).

**Short sessions.** A clock-out within a minute of the clock-in (from the plain button only) answers 409 `SHORT_SESSION`; if the person confirms, the clock-in is cancelled and nothing is counted, because it is almost always a mis-tap.

## Policies

An attendance policy (`/attendance/policies`, HR) holds the rules: working hours (or flexible), grace in and out, half-day and full-day hours, how many late or early instances are free each month and the penalty after that, how far back and how often a person may regularise, overtime (on or off, threshold, default rate, monthly cap), comp-off, whether web clock-in is allowed, whether geofencing is required, and a threshold of unapproved absences that makes HR look.

A policy applies to people by filters: departments, work locations, employee categories and employment types (an empty filter matches everyone). The person's policy is the **first active, non-default policy with the lowest priority number that matches**; otherwise the company's default policy; otherwise a built-in set (09:00 to 17:00, 10-minute grace, 4 and 8 hours for half and full day, three free late arrivals, overtime after 8 hours at 1.5, 30 days to regularise, 10 regularisations a month).

## Shifts and rosters

Shifts (`/attendance/shifts`) are `fixed`, `flexible` or `split`. A shift cannot start and end at the same time; a split shift needs a valid second part and cannot run past midnight; a shift whose end is at or before its start is marked **overnight** automatically (22:00 to 06:00 counts as eight hours). A person's shift overrides the policy's times for the days it applies.

A **roster** assigns a repeating pattern, such as early, early, late, late, off, off, to one or many people for a date range (up to about three months at a time, up to 500 people). A pattern entry can be a shift or a day off. HR can roster anyone; **a manager can roster only their own reporting line**, and every person rostered is told once for the whole range. A rostered day beats the person's fixed shift and the weekly calendar when deciding what that day is.

## Fixing a missed punch (regularisation)

`POST /attendance/regularisations` lets a person ask for a day to be corrected by giving the real in and out times and a reason. The rules:

- not for a future day, and not further back than the policy's `regularisationDaysBack`;
- no more than `regularisationPerMonth` in a month;
- the in and out times cannot be the same, and an out time at or before the in time is read as the next morning (night shift);
- only one pending or approved request per day;
- **the day must be open**: refused if the record is locked, if the day falls inside a payroll cycle whose attendance is locked, or inside a range HR locked by hand (`DAY_LOCKED`).

The request follows the approval flow in [Dashboard and approvals](/modules/dashboard-and-approvals): an approval chain if one matches, otherwise the manager or HR. The lock is **checked again at approval**, because the day may have been locked since the request was made. Approval rewrites the day's record with source `regularisation` and recomputes status and overtime from the real times. Managers are told when a request waits and the person is told the outcome.

## Overtime

A person asks for overtime for a day that has already started (never a future day): between **0.5 and 12 hours in quarters of an hour**, only if the policy pays overtime, and within the policy's monthly cap counting pending and approved requests. The approver may set a **rate between 1 and 5** (default is the policy's) and the decision goes through the same chains. HR sees every overtime request in the company; a manager sees their team's. Approved overtime is what payroll pays.

## Nightly absent marking

The `absent-marking` job runs at 00:30 UTC for every company with the Attendance app and looks back three business days so a missed run catches up. A working day becomes an `absent` record with source `system` **unless** any of these is true: before the person's joining date or after their last day; before the company's **attendance start date**; not in the person's working week; a public holiday for that person's country and location; an optional holiday that person picked; a record already exists; approved leave covers it; or its payroll cycle is locked. Marking is idempotent.

The **attendance start date** (`attendanceStartsOn`, Settings › Company profile) exists because switching Attendance on mid-month would otherwise mark everyone absent for days before anyone used it, cutting pay. Nothing before that date is ever marked absent.

Two related behaviours: **approved leave deletes system-made absences** for its days (so late approvals fix the record), and `absence-flags` (daily) tells HR once a month per person when unapproved absences reach the policy threshold, so they can decide on leave without pay.

## The working week

The company's working week is a set of weekdays, Monday to Friday by default, changed under Attendance policies › Working week (`PUT /attendance/working-week`, audited as `WORKING_WEEK_CHANGED`). It is stored in the company's **default resource calendar**, the oldest active one, which new people are given; leave counting, absent marking, the calendar, Team Today and payroll read the same set. A person with a *different* calendar of their own keeps it.

> **Note:** Calendars with alternate weeks (`weekType`) are read as one repeating week. Two-week rotas should be done with rosters instead.

## Locks for payroll

When payroll **locks attendance** for a period, every record in it becomes read-only (`isLocked`), and on the MongoDB API the locked range is also remembered (`attendance_lock_periods`) so days that had no record are protected too. HR or payroll can lock a range by hand (`POST /attendance/lock`, permission `attendance:lock`). HR can still **override** a locked day (`POST /attendance/override`) with a reason; an override that changes pay status on a locked day is written to an **adjustments** list (`/attendance/adjustments`) showing the days of pay it moves, so payroll can apply it in a later cycle. See [Payroll overview](/payroll/overview).

## Team Today and calendars

`GET /attendance/team/today` (managers, HR, system admins) lists everyone in scope with a status: `in`, `done`, `not_yet_in` (working day, grace not yet over), `absent` (working day, past the grace, nothing recorded), `on_leave` or `day_off` (weekly off, holiday or roster day off), with counts. A manager sees their whole reporting line; HR sees the company. Flexible-hours people become absent only after the end of the day. Everyone has a monthly calendar (`/attendance/calendar/me`; others' calendars need profile access) showing each day's record, holiday, leave and status plus month totals, and HR has a department-by-day **heatmap** (`/attendance/heatmap`).

## Other ways in

- **Biometric terminals, selfie check, GPS tracking** are in [Time devices](/modules/time-devices). They use the same clock-in and clock-out code with `method` set to `biometric` or `mobile`.
- **Integration feed.** `POST /api/v1/integration/punches` (an API key with `attendance:write`) accepts up to 500 punches naming a person by employee code or work email with `in`/`out`; each punch is accepted or skipped individually (unknown person, locked day, already in, no clock-in to close). See [REST API](/integration/rest-api).

## Notifications and jobs

Notifications: manager or HR told when a fix or overtime request waits (when no approval chain announces it), the requester told of the decision, people told of roster changes, HR told of absence flags. Jobs: `absent-marking` (00:30 UTC), `absence-flags` (02:45), `leave-attendance-check` (02:15), plus the device and tracking jobs on the next page. Details in [Events and jobs](/architecture/events-and-jobs).

## API areas

`/api/v1/attendance` (clock-in, clock-out, today, calendar, team/today, regularisations, overtime, lock, override, shifts, roster, working-week, policies, locations/qr, heatmap, adjustments).

## Limits

- A record has one first check-in and a running total, not a list of individual sessions in the API response.
- Two-week rotating calendars are read as a single week.
- The holiday month view in the web app still greys Saturdays whatever the company's working week; the working-day counts themselves use the real week. The reports service also assumes Monday to Friday in places.
- Policies are matched per person at the time of the punch, so editing a policy affects only punches after the change.
