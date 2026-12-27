---
title: Workplace
description: Announcements, policies, grievances, the community (forums, kudos, events) and holiday calendars, and the rules that protect confidentiality in each.
order: 10
---

**In short.** "Workplace" is the group of features that connect a company's people with each other and with HR outside of leave, attendance and pay. HR publishes **announcements** and **policies** to chosen audiences and can prove who read or accepted them. People raise **grievances** through a confidential desk, with an anonymous option. A **community** area offers spaces, threads, polls, kudos and events. **Holiday calendars** decide which days are public holidays for whom. These areas are open to every company whatever the plan (none is gated by a plan feature).

All of them are mounted under `/api/v1` (`/announcements`, `/policies`, `/grievances`, `/forums`, `/holidays`) and run on the MongoDB API through the Prisma-compatible client, with a few Mongo-only additions noted below. Every query is scoped to the company (see [Multi-tenancy](/architecture/multi-tenancy)).

## Audiences: how "who is this for" works

Announcements, policies and department spaces share one audience rule (`shared/utils/audience.ts`). An item can target **departments**, **work locations** and, for policies, **countries**. Empty means everyone. A person is in the audience when they match every target that is set: their department (or any department above it, so targeting "Sales" reaches the sub-teams), their office, and their tax country (or the company's main country if the person has none). Only active people with an active login are counted. Targets are checked against the company, so an id from another company is refused.

## Announcements

**What it is for.** One-way company news with proof of reading.

**Who.** HR admins and system admins create and manage; everyone reads the feed for what they are in the audience of.

An announcement has a title, a body (up to 10,000 characters), an optional audience, a **pinned** flag, a **requires acknowledgement** flag, a **publish time** (default now; a future time **schedules** it) and an optional **expiry**. The feed shows live announcements only, pinned first, newest first. Opening one marks it read; an announcement that asks for acknowledgement also needs the person to confirm "I have read and understood" (a request to acknowledge one that does not ask for it is refused).

**Publishing and notification.** When an announcement becomes live, the audience is notified once. This is guarded by an atomic claim on `notifiedAt`, so a retry or the sweeping job cannot notify twice. A scheduled announcement is published by the events sweep (every 10 minutes) when its time comes.

**Versions.** What happens when HR edits an announcement that people were already told about is a deliberate rule. A **small correction** (a typo: a title change of at most 3 characters and a body change of up to 5% of its length, measured by edit distance) is made quietly. **Anything bigger**, including a different audience or a changed acknowledgement rule, is a *revision*: the earlier read and acknowledgement marks are cleared, the audience is notified again, and the audit log keeps the old title and text (`ANNOUNCEMENT_REVISED`). So an acknowledgement always means "I read this version". The publish time cannot be changed after publication.

**HR views.** The manage list shows every announcement (scheduled, live, expired) with its reach: audience size, number read and number acknowledged. `GET /announcements/:id/readers` lists who has and has not read it. Archiving hides it (`active` false; nothing is deleted).

## Policies

**What it is for.** A library of company policies with versions, a record of who accepted which version, and a way to ask questions or request exceptions.

**Who.** HR admins and system admins write and publish. Everyone in a policy's audience can read and accept it. The audience can use department, office and country targets.

### Versions

A policy has a title, category (default "General"), audience, whether it **requires acceptance**, an acceptance window in days (default 7), whether it is **critical**, an optional **owner** (an active login, for example Legal or IT) and a list of **versions**. Saving text always writes a **draft** of the next version; the draft stays invisible to staff until HR **publishes** it, optionally with an "effective from" date. Publishing turns the previous published version into `superseded` and the draft into `published`, in one transaction, and the history keeps every version with its change note. People accept a **specific version**, so a new version means a new acceptance. Publishing notifies the audience (asking to accept when required) and posts an automatic note in the News space of the community (see below).

### Acceptance and the critical block

`GET /policies` returns the person's policies with a status: `info` (no acceptance needed), `accepted`, `pending` or `overdue` (past the window). Acceptance is idempotent and recorded with a timestamp. HR can see the audience with who has accepted, send a reminder to everyone still pending, and pull an organisation-wide acceptance report (rates per policy and who is missing).

A **critical** policy must require acceptance. While a signed-in person has not accepted a critical policy in their audience, the API answers every request with 403 `POLICY_ACCEPTANCE_REQUIRED` (naming the policy), except a short list that stays open so they can resolve it: authentication, policies, notifications, the dashboard counts, documents and grievances (a blocked person can still raise a grievance, for example about the policy). The check is cached for a minute per person and cleared when they accept or a critical policy is published.

### Queries and exceptions

A **query** is a question to HR about a policy. It is routed to the policy's owner if there is one, otherwise to HR admins, with a **72-hour** answer target; overdue open queries are flagged. Only HR or the owner answers, and the asker is notified. An **exception** is a request to be treated differently under a policy, with the request text, a reason and optional dates. It uses the standard approval chain (manager, then HR, unless a chain is configured; see [Dashboard and approvals](/modules/dashboard-and-approvals)). The person can withdraw a pending request. An approved exception is "in force" between its dates.

The daily job `policy-exception-expiry` (05:50 UTC) warns the person and HR a week before an approved exception ends (once) and marks it `expired` after its end date, telling the person that the policy applies to them again.

HR business partners (HR admins limited to some departments) see queries and exceptions only for people in their departments.

## Grievances

**What it is for.** A confidential desk where anyone can raise a concern (harassment, discrimination, pay, safety, conflict, policy violation, facilities, other) and have it handled by HR with a service target.

**Who.** Everyone can raise; only HR admins handle (the role `hr_admin`; system admins are not handlers by default).

### Raising a case

A case has a category, a subject, a description, a severity (`low`, `medium`, `high`, `critical`) and optionally the person it is **about**. Each gets a ticket number such as `GRV-0012` and a due date from its severity: critical 2 days, high 5, medium 7, low 14.

**Named or anonymous.** A named case is linked to the person who raised it, who sees only the conversation (not internal notes) and sees replies as coming from "HR". An **anonymous** case stores no link to the raiser at all: no user id on the case, none in notifications, none in the audit log (the raise is simply not audited). The raiser receives a **case key** once, in the form of three groups of hexadecimal characters, and the server stores only its SHA-256 hash. The raiser later sends the key in the request **body** (never in the address, so it does not end up in server logs or browser history) to read the case, reply and add files. Lose the key and the case cannot be reached by the raiser; nobody can recover it. File names and photos can identify a sender, so the screen advises an anonymous raiser to prefer a PDF.

### Who may handle a case

This is the heart of the confidentiality design. An HR admin may handle a case **unless**:

- they raised it,
- it is **about** them (the "about whom" link is stored beside the case, so the person concerned never sees it as a handler and cannot be assigned it), or
- they are an HR business partner limited to departments and the raiser is outside those departments. Anonymous cases are visible only to HR with company-wide scope, because nobody knows the raiser's department.

Assignment is allowed only to an HR admin who may themselves handle that case. New-case notifications go only to the HR admins who qualify, and carry only the category and severity.

### Handling

Handlers reply to the raiser (the first public reply moves the case to `in_review` and claims it), add **internal notes** that the raiser never sees, change severity (which recalculates the due date) and set the status: `open`, `in_review`, `resolved`, `closed`. A resolution text is required to resolve or close. **Reopening** a resolved or closed case needs a reason of at least five characters, kept as an internal note for the other HR admins. The queue sorts overdue cases first, then by severity.

### Files and retention (MongoDB API)

The raiser can attach up to **5 files** (JPEG, PNG, WebP or PDF, 5 MB each) to a case; handlers who may handle the case open them through five-minute signed links. Closed cases are kept for **7 years by default**; a system admin can set between 1 and 15 years. The daily job `grievance-retention` (03:40 UTC) **permanently deletes** cases resolved or closed longer ago than that, with their messages and files, and records a `GRIEVANCES_PURGED` audit entry with only a count.

## Community

**What it is for.** A lightweight internal social space.

**Spaces.** Every company gets a **General** space automatically. HR creates company, department or team spaces; a manager can create one space for their own team and moderates it. Visibility follows the kind: company and news spaces are for everyone; a **team** space is visible to its manager and everyone below them in the reporting line; a **department** space to members of that department. Archiving hides a space.

**Threads and comments.** A thread has a title, a Markdown body (up to 10,000 characters), up to five tags, up to five attachments (PDF, image or Word, 5 MB each) and an optional **poll** (2 to 10 options, single or multiple choice, optional closing time). Comments, @mentions (a mention never reaches someone who cannot see the space), following of tags, people and spaces, and a "following" feed complete it. The author can edit or withdraw a post for **15 minutes**; after that, or once others have replied, only HR can act. A **blocked-word list** (set by HR) rejects posts containing those words.

**Moderation.** HR, and the moderators of a space, can pin, lock or hide threads and hide comments; the author is told when their post is hidden or locked. Any person can **report** a post, comment or kudos they can see (at most 10 reports a day, and a report cannot be used to discover a private thread); HR resolves a report by hiding or keeping the content and all reporters are told.

**News space.** A special `news` space is created the first time it is needed. When a policy is published, and when a payroll run is paid (not for off-cycle runs), the system posts a short note there, written by the person who acted, unless HR switched `autoNews` off. Only HR can post in it by hand.

**Kudos.** Anyone can recognise a colleague with a badge (teamwork, customer, innovation, leadership, above and beyond) and a message, **up to 5 a month**, never to themselves. The recipient is notified and earns recognition points that the incentives module can use (see [Expenses and incentives](/payroll/expenses-incentives)). HR can hide a kudos, which also removes its points.

**Events.** Company events (town hall, celebration, training, other) are added by HR; a space's moderators add events for their space. People RSVP going, maybe or no; cancelling notifies those who said yes or maybe. HR also sees engagement analytics (threads, comments, kudos, votes, participation rate, top spaces and tags, weekly activity).

## Holidays and calendars

**What it is for.** Deciding which days are public holidays for which people, so leave, attendance and the dashboard agree.

**Calendars.** A **holiday calendar** is for one year, optionally for one country and one work location. It applies to a person by their country and office; a calendar with neither applies to everyone. There can be only one calendar for the same year, country and office (a second answers `CALENDAR_EXISTS`). Each holiday has a name, a date inside the calendar's year (one holiday per date), a type from the company's `holiday_type` list and an **optional** flag. HR creates calendars by hand, **copies** a year to the next (same day and month; a 29 February that does not exist is dropped), or starts from a **ready-made template** for Zambia, Kenya, Nigeria or India. Fixed and Easter-based dates are computed for any year; moon-dependent holidays (Eid, Maulud, Diwali, Holi) are included for 2026 and 2027 only and must be confirmed when the date is announced. Zambia and Kenya templates move a holiday that falls on a Sunday to the next free day.

**Changing holidays safely.** A holiday change affects people already booked, so the server:

- refuses a change **inside a period locked for payroll** (`HOLIDAY_PERIOD_LOCKED`),
- when a day becomes a holiday, **recounts leave** (pending or approved) that spanned it, returns the days to the balance, notifies the person and audits it,
- removes the **"absent" marks that the nightly job made** on that day (never ones a person or HR entered).

**Optional holidays (MongoDB API).** For optional holidays, each calendar has a yearly **quota** (default 2; 0 means nobody can pick; HR sets 0 to 30). A person picks up to the quota from the optional holidays of a calendar that applies to them, and may change a pick until the day before. A pick is a day off for that person only, honoured by leave counting, absent marking and the calendar. A pick on a day with approved leave is refused. HR can see who picked a date.

## Notifications

Announcements: `announcement`. Policies: `policy.published`, `policy.reminder`, `policy.query`, `policy.exception.approved|rejected|ending|expired`. Grievances: `grievance.raised`, `grievance.reply`, `grievance.update`. Community: `forum.mention`, `forum.reply`, `forum.followed`, `forum.moderated`, `forum.pinned`, `forum.report`, `forum.event`, `kudos.received`. Holidays: `leave.recounted`. See [Notifications](/architecture/notifications).

## Jobs

| Job | When (UTC) | Purpose |
|---|---|---|
| `events-sweep` | every 10 min | Publishes scheduled announcements, re-sends stuck events |
| `policy-exception-expiry` | 05:50 | Warns and expires policy exceptions |
| `grievance-retention` | 03:40 | Deletes cases past the retention period |

See [Events and jobs](/architecture/events-and-jobs).

## Limits

- Announcements and policies are plain text or Markdown; there is no rich editor, no scheduled **expiry reminder**, and no per-person acknowledgement deadline for announcements.
- A grievance has no outside escalation path; if HR is the subject of a case and there is no other eligible HR admin, nobody is eligible to handle it.
- An anonymous raiser who loses the case key cannot get it back.
- Moon-dependent holidays are approximate until confirmed and exist only for 2026 and 2027 in the templates; holiday dates in the templates come from public calendars, not from an official gazette.
- Community search is text matching, not full-text indexing, and there are no direct messages.
