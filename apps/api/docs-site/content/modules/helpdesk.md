---
title: Helpdesk
description: How employees raise questions to HR as tickets, how HR works them with owners and a response clock, and what the system does by itself.
order: 11
---

**In short.** The Helpdesk is where an employee asks HR a question or reports a problem ("my payslip looks wrong", "I need a letter") and HR answers it as a numbered ticket. Each ticket has a category, a priority, an owner and a response target, and the system keeps track of whether HR is on time. It exists only in the MongoDB API, which is the production system.

## Who uses it

| Person | What they can do |
|---|---|
| Any signed-in employee | Raise tickets, see their own tickets, reply, attach files, close or reopen their own ticket. |
| HR admin and System admin ("staff") | See every ticket in the company, assign an owner, change status and priority, write internal notes, attach internal files, manage categories. |
| A person a ticket is assigned to | Sees that ticket like the requester does (assignees must be HR or System admins, so this is normally staff anyway). |

Anyone else asking for a ticket they have no part in gets a plain "not found" (404), not "forbidden": the system does not confirm that the ticket exists.

The Helpdesk is a plan feature (`helpdesk`). It is included in every plan except "Payroll only" (see [Plans and apps](/architecture/plans-and-apps)). The routes are mounted at `/api/v1/helpdesk` and every request is scoped to the signed-in person's company (see [Multi-tenancy](/architecture/multi-tenancy)).

## The main records

There are two collections, both created per company:

- **Categories** (`helpdesk_categories`): a name and a response target in hours. A company that has never opened the Helpdesk gets seven defaults the first time anyone asks for categories: Payroll and payslips (24 h), Leave (24 h), Attendance (24 h), Documents and letters (48 h), Policies (72 h), IT and assets (48 h), Other (72 h). Names are unique per company.
- **Tickets** (`helpdesk_tickets`): the ticket number, subject, description, category (name copied onto the ticket), priority, status, requester, assignee, the comments and the attachments (both stored inside the ticket), and the clock fields described below.

Ticket numbers look like `HD-0007`. They come from a per-company counter that is incremented atomically, so two people raising a ticket at the same moment never get the same number.

## The life of a ticket

```mermaid
stateDiagram-v2
    [*] --> open
    open --> in_progress: HR replies or picks it up
    in_progress --> waiting: HR needs more from the requester
    waiting --> in_progress: requester replies
    in_progress --> resolved: HR marks resolved
    resolved --> closed: 7 days pass, or someone closes it
    resolved --> in_progress: reopened
    closed --> open: reopened
```

HR can set any status by hand. The automatic moves are:

- An HR reply (not an internal note) on an `open` ticket moves it to `in_progress`.
- The requester replying to a `waiting` ticket moves it back to `in_progress`.
- A ticket that has been `resolved` for 7 days is closed by the maintenance job (below).

The requester can only close or reopen their own ticket. Priority and owner can be changed by staff only; a requester trying it gets 403. Nobody can comment on or attach a file to a closed ticket until it is reopened.

## Priority and the response clock

The category gives a target in hours. The ticket's priority scales it:

| Priority | Multiplier | Example for a 24-hour category |
|---|---|---|
| urgent | x 0.25 | 6 hours |
| high | x 0.5 | 12 hours |
| normal | x 1 | 24 hours |
| low | x 2 | 48 hours |

The due time is stored on the ticket (`dueAt`) together with the original target (`slaHours`). Two rules make the clock fair:

1. **It pauses while the ticket waits on the requester.** When status becomes `waiting`, the time is noted; when it leaves `waiting`, the waited time is added to the due time. HR is not penalised for time spent waiting for an answer.
2. **It recalculates when priority changes.** Raising a ticket to urgent pulls the due time in; the clock is always "created time + target x multiplier + paused time".

A ticket is shown as **overdue** when it is not resolved, closed or waiting and its due time has passed. The list endpoint counts overdue tickets and can filter on them. Reopening a ticket clears its resolved and closed timestamps.

> **Note:** the clock measures calendar hours, not working hours. There is no working-calendar or holiday logic in the Helpdesk.

## Raising and answering tickets

**Raising.** `POST /helpdesk/tickets` takes a category, a subject (3 to 140 characters), a description (3 to 4,000), and an optional priority (default normal). The body is validated with a strict schema, so unknown fields are rejected. Inactive categories cannot be chosen. All HR and System admins (except the requester, if they are one) are notified.

**Replying.** Comments are up to 4,000 characters. Staff may mark a comment **internal**: internal notes are removed from what the requester sees. A reply by HR notifies the requester; a reply by the requester notifies the assignee, or all staff if nobody owns the ticket yet.

**Assigning.** Staff set `assigneeUserId`. The server checks that the person is an active member of the same company holding the hr_admin or system_admin role; anything else is refused with 400. The new owner is notified (unless they assigned it to themselves). `GET /helpdesk/staff` lists the people a ticket can be given to.

**Listing.** `GET /helpdesk/tickets` returns `{ items, total, page, pages, counts }`. Everyone sees tickets where they are the requester or assignee; staff can pass `scope=all` to see the whole company. Filters: status (including a combined `active`), category, priority, assignee (`me`, `none` or an id), overdue, and a text search over subject, number and description. Paging is 25 per page by default, 100 at most. The `counts` block (per status plus overdue) is what drives the badges in the web app.

## Files on tickets

Files are photos and PDFs: JPEG, PNG, WebP or PDF, up to 5 MB each and 10 per ticket. The type is decided by the declared content type and the file name is cleaned (only letters, digits, dot, dash, space and underscore survive). Files go to the company's object storage under `helpdesk/<company-id>/<ticket-id>/...`; the storage keys are never sent to the browser. To view a file the client asks the API, which returns a short-lived signed link valid for 5 minutes.

Staff can mark an upload **internal**; internal files are hidden from the requester both in the ticket view and when the download is requested directly. If object storage has not been configured, uploads answer 503 with a clear message rather than failing silently.

## Categories

Staff create categories (name 2 to 60 characters, target 1 to 720 hours) and can rename them, change the target or switch them off. Switching off hides a category from the picker for new tickets; tickets already raised keep it. Staff can list inactive ones with `?all=1`. Each change is written to the [audit log](/security/audit-log) (`HELPDESK_CATEGORY_CREATED`, `HELPDESK_CATEGORY_UPDATED`), as are ticket creation and ticket updates.

## Notifications

All of these go through the common notification layer (see [Notifications](/architecture/notifications)), carry a link to `/helpdesk?ticket=<id>`, and belong to the "Workplace" preference group, so people can switch them per channel.

| Type | Sent to | When |
|---|---|---|
| `helpdesk.new` | HR and System admins | A ticket is raised. |
| `helpdesk.reply` | The other side | A public reply is posted. Internal notes notify nobody. |
| `helpdesk.status` | The requester (or staff when the requester reopens) | Status changes: in progress, waiting, resolved, closed, reopened. The "waiting" and "resolved" messages tell the person what to do next. |
| `helpdesk.assigned` | The new owner | Ownership changes. |
| `helpdesk.overdue` | The assignee, or all staff if unassigned | A ticket first passes its target. |

Notification sending is best effort: a failure to notify never blocks the ticket action itself.

## The maintenance job

`helpdesk-maintenance` runs at ten past every hour (UTC) for each company that has the feature. It is idempotent. It does two things (see [Events and jobs](/architecture/events-and-jobs)):

1. Tickets resolved for more than 7 days are closed, and the requester is told that replying will reopen it.
2. Open or in-progress tickets past their due time that have not been flagged before get an `escalatedAt` stamp and one overdue notification. Because of the stamp, HR is told once per ticket, not every hour.

Each run processes at most 500 tickets of each kind; the next run picks up the rest.

## Links to other parts of the product

- The [Approvals inbox](/modules/dashboard-and-approvals) shows a count of helpdesk tickets that need an answer for HR, linking to the Helpdesk page.
- The [AI assistant](/modules/assistant) can list a person's own tickets, give HR an overview (counts, overdue, oldest open), and **prepare** a ticket for the person to review and send. It never creates one by itself.
- The [Alumni portal](/modules/alumni) is separate: former employees use letter requests there, not Helpdesk tickets.

## Limits

- MongoDB API only; the older Postgres code has no Helpdesk.
- One owner per ticket; there are no teams, queues or automatic assignment rules.
- Targets are in calendar hours; there is no business-hours calendar.
- No email-in: tickets are raised in the app (or proposed by the assistant), not by sending an email.
- Attachments are limited to the four file types above, and a ticket holds at most 10.
- Comments and descriptions are plain text; there is no rich formatting.
