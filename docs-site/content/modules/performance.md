---
title: Performance management
description: Goals with weighted KPIs, and the advanced appraisal system with competencies, self and manager reviews, anonymous 360 feedback, calibration, the 9-box grid, publishing and improvement plans.
order: 9
---

**In short.** Performance has two layers. The first is **goals and KPIs**: a manager agrees measurable goals with a person for a quarter or a year, and at the end records what was achieved. The second is **appraisals**, a full review cycle where people rate themselves, their manager rates them, colleagues give anonymous 360-degree feedback, HR calibrates the results, and the outcome is published and acknowledged. A scale rule makes the two halves comparable, and the system is built so that nobody can be identified from anonymous feedback and nobody can review or calibrate their own result.

## Packaging

| Layer | Plan feature | Included in |
|---|---|---|
| Goals and KPI appraisal | `pms` | Enterprise plan, or as an add-on |
| Advanced appraisals, 360, calibration, 9-box, improvement plans | `pmsAdvanced` | Enterprise plan, or as an add-on |

See [Plans and apps](/architecture/plans-and-apps). Goals are served at `/api/v1/performance` (the Mongo router `performance.extras.mongo.ts` adds extra routes in front of the shared `performance.router.ts`). Appraisals are Mongo-only and are served at `/api/v1/appraisal` by `appraisal.mongo.router.ts`.

## Part 1: Goals and KPIs

### Cycles

HR creates **goal cycles** (`performance_cycles`): a name, a period (`quarterly` or `yearly`), a start and an end date, and a status of `open` or `closed`. One click creates the four quarters and the full year for the current year and skips any that already exist. A closed cycle cannot receive new goals or reviews until HR reopens it.

### A goal

A goal belongs to one person in one cycle. It has a title, a description, an optional **deadline** (not in the past) and **1 to 5 KPIs**. Each KPI has a name, a numeric **target**, a unit and a **weight**; the weights must add up to exactly 100.

**Who sets goals.** HR (an HR admin or system admin) can set goals for anyone active. A manager can set goals for people below them in the reporting line. **Nobody sets, reviews or withdraws their own goals**; the server refuses it whatever role the person holds.

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> sent: manager sends
    sent --> accepted: person accepts
    sent --> returned: person sends back with a note
    returned --> sent: manager edits and resends
    accepted --> reviewed: manager records results
    reviewed --> acknowledged: person acknowledges
    reviewed --> accepted: HR reopens the review
    draft --> withdrawn
    sent --> withdrawn
    accepted --> withdrawn
```

- A **draft** is invisible to the person; only a goal that has been sent shows in their list.
- The person **accepts** the goal or **returns** it with a note saying what should change. The manager is notified either way.
- Only drafts and returned goals can be edited.
- While a goal is accepted the person can report **progress** (0 to 100 per cent, with an optional note); the manager is notified, and the last 50 updates are kept.
- The manager can **withdraw** a goal. Before the person accepts, no reason is needed; after, a reason is required and the person is told. A reviewed goal cannot be withdrawn: HR must reopen the review first, with a reason of at least five characters (never for their own goal, and not while the cycle is closed).

### Scoring a goal

At review time the manager enters what was achieved for **every** KPI. The result is a weighted percentage:

`score = sum over KPIs of ( weight / total weight ) x min( 150%, achieved / target ) x 100`

Each KPI counts for at most 150% of its target, and not less than zero, so one runaway number cannot hide the others. The score maps to a rating:

| Score | Rating |
|---|---|
| 110 and above | Exceeds expectations |
| 90 to under 110 | Meets expectations |
| 70 to under 90 | Partly meets expectations |
| Under 70 | Below expectations |

The person is told and acknowledges the review, optionally with a comment. Reviewing a goal also triggers a recalculation of the goals half of any appraisal of that person that has not yet been published.

### Extra data on the MongoDB API

The shared schema has no columns for a goal's deadline, progress or history, so the Mongo API keeps them in a companion collection, `performance_goal_meta`, one row per goal: the deadline, the progress log, a short history of withdrawals and reopenings, and "reminded on" markers. This keeps the other database mode unaffected.

### Goal reminders

The job `goal-reminders` runs daily at 05:00 UTC for every company with performance enabled. It sends at most one reminder per goal, kind and day:

- a goal **waiting for acceptance for 3 days** reminds the person;
- an accepted goal whose **deadline is within 3 days** reminds the person; once the deadline has **passed** it reminds both the person and the manager;
- an accepted goal whose **cycle has ended** without a review reminds the manager.

## Part 2: Appraisals

### The building blocks

- **Competencies** (`appraisal_competencies`): the qualities people are rated on. A company starts with six defaults (communication, ownership, collaboration, problem solving, customer focus, leadership); HR adds more or switches them off.
- **A review cycle** (`appraisal_cycles`): a name, dates, a rating **scale maximum** (3 to 10, default 5), the **goals weight** (0 to 100, default 50, the share of the final score that comes from goals), 1 to 15 competencies, whether **peer review** is on, and optionally a **linked goal cycle** whose goals are counted. If none is chosen and exactly one goal cycle is open, that one is used.
- **An appraisal** (`appraisals`): one per person per cycle, holding the self section, the manager section, the scores and the calibration.
- **Peer feedback** (`appraisal_peer_feedback`) and **improvement plans** (`improvement_plans`).

### The cycle

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> active: HR launches
    active --> calibration: HR opens calibration
    calibration --> active: back for corrections
    calibration --> published: HR publishes
    published --> closed
```

**Launching** creates one appraisal for every active, non-terminated employee (or a chosen list) with their manager at that moment, and notifies each person that their self appraisal is open. The cycle is first "claimed" (draft to launching), so two quick clicks produce one launch; if anything fails midway, the half-made appraisals are removed and the cycle goes back to draft. HR can add late joiners to a running cycle.

### Step by step

1. **Self appraisal.** The person rates themselves on every competency (an integer within the scale) and may add a comment. The manager is notified.
2. **Peers.** The person, their manager or HR names **3 to 5** colleagues while the cycle is active. The person themselves and their manager are not valid peers. Each peer is told they were asked, and that their answers are anonymous.
3. **Manager review.** The manager rates every competency, gives a **potential** rating from 1 to 3 and a written comment. The manager is the one in the appraisal, or anyone above the person in the reporting chain who has the manager role. If the manager is absent, **HR can write the review without the self appraisal**, with a reason that is stored on the appraisal (`selfSkipped`).
4. **Calibration.** HR moves the cycle to `calibration`, compares results across people, and may set a **final score** between 0 and 150 for a person, always with a reason. The previous score, the new score, the reason and who did it are kept and audited.
5. **Publish.** HR publishes the cycle. Publishing is refused while anyone still waits for the manager's review (HR can remove a leaver or skip a self appraisal). On publishing, every person is notified that their result is ready.
6. **Acknowledge.** The person reads the result and acknowledges it, optionally with a comment; the manager is told.

### Scale and scoring

Goals and competencies use different scales, so competency ratings are converted onto the same one as the rating bands. From scale version 2 the lowest rating counts as **40%** and the top rating as **120%**, in a straight line. On a 1 to 5 scale: 5 is 120%, 4 is 100%, 3 is 80%, 2 is 60%, 1 is 40%. So a perfect appraisal can reach "Exceeds expectations" and a 4 out of 5 is "Meets".

`final = ( goal score x goals weight + competency score x (100 - goals weight) ) / 100`

The **goal score** is the average score of the person's reviewed goals in the linked goal cycle (or, with no link, those reviewed during the review cycle's dates). If the person has no reviewed goals, the competency score is the result. If HR calibrated, the calibrated figure is the final score. Scores are **recomputed** until publication: when a goal is reviewed or reopened, when calibration opens, at each calibration and just before publishing. **After publishing, scores are frozen**; an appraisal published under an earlier scale keeps the scores it was published with. The scale version is stored on every appraisal.

### 360 feedback and anonymity

Anonymity is enforced by the server, not by the web page:

- Peer feedback is shown only when **at least 3 people have answered**. With fewer, the person and even the manager see only the counts (how many were asked and answered). That is why the system insists on 3 to 5 peers: with fewer than 3 possible answers the feedback could never be shown without identifying writers.
- Before publication the person reviewed sees **only counts**. After publication they see the averages per competency and the comments, **never who wrote them**. Their manager and HR can see the averages and comments once 3 people have answered, but the writers are not shown to them either.
- Comments are listed in an order that is stable for each viewer but is not the order people answered in (it is a hash of the appraisal, the viewer and the response), so timing cannot reveal a writer.
- If a comment names its writer ("as I said in the Monday meeting..."), HR can **hide** or **edit** it, with a recorded reason. The original stays in the stored record; the person sees the edited version. Moderation is allowed only before publication.
- HR can see **which peers have not answered** and nudge them (at most once a day each), or replace a reviewer who has not answered. Once someone has answered they cannot be replaced.
- Peers answer through `GET /appraisal/feedback/mine` and `POST /appraisal/feedback/:id` while the cycle is active.

The daily job `appraisal-reminders` (05:15 UTC) sends a peer **one** reminder three days after they were asked, for companies with advanced performance.

### Who sees what

| | The person | Their manager | HR |
|---|---|---|---|
| Own self appraisal | Always | Yes | Yes |
| Manager's review, scores, final result | After publication | Yes | Yes |
| Calibration details | Never | Yes | Yes |
| 360 results | After publication: averages and comments, never the writers | Averages and comments once 3 people have answered, never the writers | Same, plus moderation tools and the list of who has not answered |

### Nobody reviews themselves

A person can never review or calibrate **their own** appraisal. If an HR admin is also the person being appraised, another HR admin or a system admin does it; only when there is nobody else may a system admin handle their own. The same applies to HR starting an improvement plan for themselves and to reopening one's own goal review.

### Distribution and 9-box

`GET /appraisal/cycles/:id/summary` returns, for reviewed appraisals, the **rating distribution** and a **9-box grid**. Performance is "low" under 80, "medium" under 105 and "high" from 105; potential is the manager's 1 to 3. Each box lists names. HR sees everyone; a manager sees only their own team.

### Improvement plans

A manager (for people below them) or HR can set up a **plan**: a reason, an end date in the future and 1 to 8 objectives. A person can have only one active plan. The manager ticks objectives off and adds notes (the person can add notes but cannot mark objectives done). The plan can be **extended** (new end date, note required) or **closed** as successful or unsuccessful (note required). The person is notified at start, extension and close.

## Notifications

Goals: `performance.goal.sent`, `.accepted`, `.returned`, `.reviewed`, `.acknowledged`, `.withdrawn`, `.reopened`, `.progress`, plus the reminder kinds `.due`, `.overdue`, `.unaccepted`, `.review_due`. Appraisals: `appraisal.started`, `.self_submitted`, `.feedback_requested`, `.feedback_reminder`, `.published`, `.acknowledged`, `.plan`. See [Notifications](/architecture/notifications).

## Audit trail

Goal actions (`GOAL_CREATED`, `GOAL_REVIEWED`, `GOAL_WITHDRAWN`, `GOAL_REVIEW_REOPENED` and others) and appraisal actions (`APPRAISAL_CYCLE_CREATED`, `_LAUNCHED`, `_STATUS`, `APPRAISAL_MANAGER_REVIEW`, `APPRAISAL_CALIBRATED`, `APPRAISAL_PARTICIPANT_REMOVED`, `APPRAISAL_COMMENT_MODERATED`, `IMPROVEMENT_PLAN_CREATED` and others) are recorded; see [Audit log](/security/audit-log).

## API areas

`/api/v1/performance` (cycles, goals and their actions, `/people` picker) and `/api/v1/appraisal` (`/competencies`, `/cycles`, `/appraisals`, `/feedback`, `/plans`). All requests use strict schemas and are scoped to the company; a goal or appraisal you may not see answers 404.

## Limits

- Goals and appraisal ratings are not connected to pay: no merit increase or bonus is computed from them. Salary revisions and pay reviews are in [Payroll](/payroll/overview).
- Peer feedback cannot be configured below 3 reviewers, and there is no anonymous upward feedback outside a cycle.
- The calibration screen is a per-person edit with a reason; there is no bulk forced-distribution tool.
- The 9-box thresholds (80 and 105) are fixed, not configurable per company.
- Only one scale version (2) is applied to new work; the version number exists so that older published appraisals keep their scores.
