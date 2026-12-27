---
title: Confirmation (probation)
description: How a probation review moves from the manager's rating to HR's decision, how reminders work, and how confirmation and extension letters are produced from company templates.
order: 7
---

**In short.** Confirmation is the workflow that closes a probation period. HR opens a review for someone whose probation is ending, the manager rates them and recommends what to do, and HR makes the final decision: confirm, extend or not confirm. Confirmed and extended people receive a letter, produced as a PDF from a template the company can edit. The employee only ever sees the outcome, never the manager's review.

## What it is for

A probation period is a legal and practical checkpoint, and companies want a record that someone actually looked at it. Without a workflow, a probation end date passes quietly and the person stays on probation indefinitely. Confirmation gives the company a dated, audited trail: who rated the person, what was recommended, who decided, why, and what the person was told.

The module exists only on the MongoDB API (production). The router is `apps/api/src/modules/employees/confirmation.mongo.router.ts`, mounted at `/api/v1/confirmation`. It is a plan feature called `confirmation`, included in the Growth and Enterprise plans (see [Plans and apps](/architecture/plans-and-apps)). Cases are stored in the collection `confirmation_cases`; the company's letter templates in `confirmation_templates`.

## Who is involved

| Person | Part in the process |
|---|---|
| **HR admin or system admin** | Opens a review, reassigns the reviewer, writes the review for an absent manager, cancels a stuck case, makes the decision, edits letter templates. |
| **Reviewing manager** | The person's direct manager (or the manager HR reassigned the review to) rates the person and gives a recommendation. |
| **The employee** | Sees that a review exists and its final outcome, and can download their letter. Never sees the review itself. |

## How probation is represented

The data model has no "on probation" status. A person is on probation when they have a `probationEndDate` and no `confirmationDate`. Confirming sets the confirmation date to today; extending moves the probation end date. The employee's profile therefore stays the single source of truth, and the review is the record of how the date was decided. HR sets the probation end date on the profile (see [Employees](/modules/employees)).

## The flow

```mermaid
stateDiagram-v2
    [*] --> manager_review: HR opens the review
    [*] --> hr_decision: no manager, HR opens it
    manager_review --> hr_decision: manager submits review
    hr_decision --> closed: HR decides
    manager_review --> closed: HR cancels
    hr_decision --> closed: HR cancels
```

### Finding who is due

`GET /confirmation/due` lists active people who are not yet confirmed, have a probation end date within the next 90 days (or already passed) and have no open review. HR sees everyone; a manager sees only their own direct reports. Only HR can actually start a review from that list.

### Opening a review

`POST /confirmation/cases` (HR only) opens a case for one employee. The server refuses when:

- the person has no probation end date ("Set one on their profile first"),
- they are already confirmed,
- a review for them is already open,
- the caller is trying to open a review **for themselves**.

If the person has a manager, the case starts in `manager_review` and the manager is notified ("Probation review: ..."). If there is no manager, there is nobody to rate them, so the case starts directly in `hr_decision` and HR is told it is waiting.

### The manager's review

`POST /confirmation/cases/:id/review` carries:

- a **rating** from 1 to 5,
- **strengths** (required text),
- **concerns** (text; required unless the recommendation is to confirm),
- a **recommendation**: `confirm`, `extend` or `not_confirm`,
- **extensionMonths** (1 to 12) when recommending an extension.

Only the reviewing manager may submit it, and never for themselves. If the manager has left or is away, HR can write the review on their behalf, but must give a reason of at least five characters; the case remembers that it was written on behalf of someone and the audit log has a separate action (`CONFIRMATION_REVIEWED_ON_BEHALF`). HR can never review a case about themselves. The update is conditional on the case still waiting for the manager, so a double click or two people acting at once produce one review and a 409 for the other.

When the review is in, the case moves to `hr_decision` and every HR admin and system admin (other than the submitter and the employee) is notified.

### HR's decision

`POST /confirmation/cases/:id/decide` takes an `outcome` of `confirmed`, `extended` or `not_confirmed`, a `note`, and for an extension a `newEndDate`. The rules are deliberately strict:

- HR cannot decide **their own** confirmation.
- Any outcome other than `confirmed` needs a written reason.
- **Early confirmation needs a deliberate yes.** If the probation end date is still in the future, the server answers 409 with the code `EARLY_CONFIRMATION` and a message such as "Probation ends on ..., N days from now. Confirm anyway?". The client resends with `ackEarly: true`, and the decision is stored with an `early` marker.
- An **extension** must give a new end date after the current one and at most 366 days later.
- The case is claimed with a conditional update, so only one decision can ever be recorded.

Effects on the employee record: `confirmed` sets `confirmationDate` to today (and writes a separate `EMPLOYEE_CONFIRMED` audit entry); `extended` sets the new `probationEndDate`. For `not_confirmed` the product records the decision and tells HR "Start an exit for this person if you are ending the employment". It does **not** end the employment itself; that is done in [Exits](/modules/exits).

### What the employee sees

Visibility is enforced in the server's `view()` function, not in the web page. HR and the reviewing manager see the whole case. The employee sees the case with its status shown as `in_review` until it closes, and after the decision sees only the outcome, the new end date and the decision time. The review text, the recommendation, the concerns and HR's note are removed from the response. The notification to the employee says only "you are confirmed", "your probation has been extended until ..." or "your probation review is complete; HR will talk to you". A cancelled review is not shown to the employee at all (it is HR housekeeping).

### Reassigning and cancelling

If the reviewing manager left, moved or is away, HR can hand the review to another active manager (`POST /confirmation/cases/:id/reassign`, with a reason; only while the case waits for the manager, and a person cannot be assigned to review themselves). The new reviewer is notified and the history keeps who handed it over and why.

If a case is stuck, HR can cancel it with a reason (`POST /confirmation/cases/:id/cancel`). The case closes with the outcome `cancelled`, the person reappears in the "due soon" list and a new review can be opened.

## Letters

Confirmed and extended cases can produce a letter as a PDF. The wording comes from two **templates** per company (one for confirmation, one for extension). If HR has never edited them, built-in defaults are used. Templates are plain text with placeholders in braces:

`{name}`, `{designation}`, `{date}`, `{company}`, `{newEndDate}`, `{probationEndDate}`, `{employeeCode}`.

HR edits them with `PUT /confirmation/templates`; a template that uses an unknown placeholder is refused, and the response lists the valid ones (so a typo such as `{nme}` can never reach an employee). `GET /confirmation/templates/preview?kind=confirmed|extended` renders a sample letter with made-up details so HR can check it before anyone receives one.

`GET /confirmation/cases/:id/letter` returns the PDF for a closed case with a confirmed or extended outcome. It can be opened by HR, the reviewing manager and the employee themselves. The text is HTML-escaped before it goes into the page, so a name or template cannot inject markup. The PDF is made by the same browser-based engine that produces payslips (see [Payslips and rounding](/payroll/payslips-rounding)). The designation is the person's job position title, or "your role" if none is set. A changed template affects letters generated afterwards; the letter is generated on request rather than stored.

## Reminders

The daily job `probation-reminders` (05:30 UTC) looks at every company that has the confirmation feature. For each active, unconfirmed person whose probation ends in the next 30 days it tells **HR and the manager** once at "within 30 days" and once at "within a week" (7 days or less). People who already have an open review are skipped. Each reminder has a stable event id made of the person, the threshold and the end date, so running the job twice, or running it after a restart, never sends the same reminder twice, but if HR extends the probation the reminders start again for the new end date. See [Events and jobs](/architecture/events-and-jobs).

## Notifications

| Type | Sent to | When |
|---|---|---|
| `confirmation.review_opened` | Reviewing manager | Review opened or reassigned to them |
| `confirmation.hr_waiting` | HR | Review ready for decision, or opened for a person with no manager |
| `confirmation.decided` | Employee and reviewing manager | HR decided (the employee gets only the outcome) |
| `confirmation.due` | HR and manager | 30 and 7 days before probation ends |

## Audit trail

`CONFIRMATION_STARTED`, `CONFIRMATION_REVIEWED`, `CONFIRMATION_REVIEWED_ON_BEHALF`, `CONFIRMATION_REASSIGNED`, `CONFIRMATION_CANCELLED`, `CONFIRMATION_DECIDED`, `EMPLOYEE_CONFIRMED` and `CONFIRMATION_TEMPLATE_CHANGED` (which records which templates changed, not their text). See [Audit log](/security/audit-log).

## API areas

All under `/api/v1/confirmation`: `/due`, `/cases` (list, open), `/cases/:id` (read, `/review`, `/reassign`, `/cancel`, `/decide`, `/letter`) and `/templates` (read, save, `/preview`). Requests use strict schemas and every lookup includes the company id; a case you are not allowed to see answers 404, not 403.

## Limits

- The review has one overall rating and free text. There are no configurable review forms, competencies or multi-reviewer probation reviews (the richer appraisal tools are in [Performance](/modules/performance)).
- "Not confirmed" does not terminate anyone, and there is no automatic link to the exit workflow beyond the hint shown to HR.
- Letters are generated on demand and are not filed in the employee's documents automatically; the letter layout is a simple company-name header and text, with no logo or signature image.
- The probation end date is not set by this module; HR maintains it on the employee profile.
