---
title: Recruitment
description: Job openings, candidates, the hiring pipeline, interviews, offers, hiring into onboarding, and the public careers page with its protections.
order: 8
---

**In short.** Recruitment runs the path from "we need someone" to "they are an employee". A manager asks for an opening, HR approves it, candidates are added (by HR, by the hiring manager, by employee referral, or by the public careers page), they move through stages and interviews, HR makes an offer, and an accepted offer becomes an employee record with an onboarding request ready for the new joiner. Companies can also publish selected openings on a public page that search engines and job boards can read.

## What it is for and how it is packaged

The module covers the internal process and an optional public face. It is a plan feature called `recruitment`. It is **not** part of Starter, Growth or Enterprise by default; a company buys it as an add-on (see [Plans and apps](/architecture/plans-and-apps)). Without it, all `/api/v1/recruitment` routes and the public careers page answer as if they did not exist.

On the production MongoDB API the core service (`recruitment.service.ts`) runs through the Prisma-compatible client (see [Two database modes](/architecture/two-database-modes)), and two Mongo-only routers sit in front of it: `recruitment.extras.mongo.router.ts` (email templates, calendar files, CV files) and `careers.mongo.router.ts` (the careers page). Everything is mounted under `/api/v1/recruitment`, except the unauthenticated public routes under `/api/v1/public/careers`.

## Who uses it

| Role | What they can do |
|---|---|
| **HR admin** | Create and change openings, approve manager requests, add and move candidates, make offers, hire, send candidate emails, set up the careers page. |
| **Manager** | Request an opening for their own team; as **hiring manager** of an opening, add candidates, move stages, schedule interviews and reject candidates for that opening. |
| **Interviewer** (any active user) | See the candidates they are assigned to interview (interview details and CV only) and record feedback. |
| **Any employee** | See open positions (the internal job board) and **refer** someone for an open position; see the progress of their own referrals. |

The recruitment code treats "HR" as the `hr_admin` role. A system admin does not automatically get HR powers here.

## Openings

An **opening** (`job_openings`) describes a post to fill. Its main fields:

- **title**, **description**, **department**, optional **job position** and **work location**;
- **employment type**, validated against the company's `employment_type` list of values (for example full time, part time, contract, intern);
- **openings** (the number of seats, 1 to 500);
- an optional **pay range** (`salaryMin`, `salaryMax`, in the company's base currency; the range must not be upside down) and an optional **experience range** in years;
- the **hiring manager**;
- the **reason** for the post: `new_post`, `replacement`, `temporary_cover`, `internal_transfer`, `seasonal` or `project_contract`. A replacement or temporary cover must name the person being replaced or covered.

### Approval of requests

When HR creates an opening it is `open` at once. When a **manager** creates one it is `pending_approval` and must name themselves as hiring manager (managers request openings for their own team). All HR admins are notified, and an HR admin **other than the requester** approves or rejects it (a rejection needs a reason). The requester is notified of the outcome. Statuses are `pending_approval`, `open`, `on_hold`, `closed` and `rejected`. A closed opening must be reopened before it can be edited, and a pending or rejected request cannot have its status changed directly.

HR sees every opening with pipeline counts per stage. Other people see open ones plus those they requested or manage.

## Candidates and the pipeline

A **candidate** belongs to one opening. Stages are:

```mermaid
flowchart LR
    A[applied] --> S[screening]
    S --> I[interview]
    I --> O[offer]
    O --> H[hired]
    A --> R[rejected]
    S --> R
    I --> R
    O --> W[withdrawn]
```

`offer` and `hired` cannot be set by editing the stage: they are reached only through "Make offer" and "Hire", so the rules around them cannot be bypassed. Rejecting needs a reason. `hired` is final. Only HR can bring back a rejected or withdrawn candidate. A candidate with an **accepted offer** cannot be rejected or closed until HR withdraws the offer with a reason; this stops a promise being dropped silently. Rejecting or withdrawing a candidate cancels their scheduled interviews and marks an open offer as declined.

### Adding candidates

Candidates arrive in four ways, recorded in the `source` field:

1. **HR or the hiring manager** adds them by hand (source from the company's `source_of_hire` list of values).
2. An **employee refers** someone (source `referral`). The referrer is recorded; HR and the hiring manager are notified; when the referral is hired the referrer is told and HR can nominate a referral incentive through the incentives module (see [Expenses and incentives](/payroll/expenses-incentives)).
3. The **careers page** (source `careers`), described below.
4. A **CV link** can be pasted (any http or https address), or a CV **file** uploaded (below).

**Duplicate protection.** Adding the same email twice to one opening is refused. If the email is already known elsewhere (a candidate for another opening, or someone on the staff list, current or former), HR and the hiring manager get a 409 `DUPLICATE_CANDIDATE` listing the matches and may continue only by sending `allowDuplicate`. A referral that matches is simply turned away with a polite message: HR already has the person's details.

### Visibility

HR and the opening's hiring manager (or requester) see full details, including contact data and offer terms. An **interviewer** who is not one of those sees only the candidate's profile, their own interviews and the CV. The CV file is private: it is opened through a short-lived signed link (300 seconds), never a permanent address. Candidate search (`GET /recruitment/candidates?q=`) matches words in the name or email, limited to the openings the caller may work on.

## Interviews

HR or the hiring manager schedules an interview with an active user as interviewer, a time (not more than ten minutes in the past) and a mode (`video`, `phone`, `in_person`). A first interview moves an applied or screening candidate to `interview`. The interviewer is notified. After the interview only the **assigned interviewer** records feedback: a rating 1 to 5, a recommendation (`strong_hire`, `hire`, `no_hire`, `strong_no_hire`) and text. The scheduler and the hiring manager are notified.

Each interview has a downloadable calendar file (`GET /recruitment/interviews/:id/ics`, standard `.ics`, one hour long, with text properly escaped). It is also attached to the interview email.

## Emails to candidates

HR can edit four email templates per company: interview invitation, rejection, offer, and "application received". They use placeholders (`{candidate}`, `{role}`, `{company}`, `{date}`, `{time}`, `{mode}`, `{link}`, `{pay}`, `{joining}`, `{note}`); an unknown placeholder is refused when saving. A line whose placeholder is empty (for example no meeting link) is dropped so the mail never shows an empty label.

Nothing is sent silently except the automatic "application received" mail. For all others HR first calls **preview**, may edit the subject and text, and then **send**. Every sent mail is recorded in the candidate's history (`CANDIDATE_EMAIL_SENT`). The rejection mail can reject the candidate in the same action, which needs a reason that is kept on the candidate and **not** sent. If the mail fails to send, the response says so and, if the candidate was rejected in that step, tells HR to resend the mail from the candidate's page.

## Offers and hiring

**Making an offer** (HR only) needs a yearly pay figure, a joining date and an optional note. The server enforces:

- the joining date is not in the company's past;
- at least one **completed interview with feedback**, or an explicit reason to skip (`skipInterviewReason`, which is audited);
- pay inside the opening's range, otherwise a 409 `OFFER_OUT_OF_RANGE` that HR must confirm with `confirmOutOfRange`;
- the opening is still open, and no accepted offer already stands.

HR records the candidate's answer (accepted or declined). A declined offer withdraws the candidate. An offer (made or accepted) can be **withdrawn** with a reason; the candidate goes back to the interview or screening stage.

**Hiring** needs an accepted offer. It also checks the **seats**: a one-seat opening cannot take a second hire ("All 1 seat of this opening are filled. Add a seat to the opening before hiring another person"). To prevent two clicks creating two employees, the candidate is first "claimed" with a conditional update, and if two hires race for the last seat the later one gives its place back and the duplicate employee record is archived. Hiring then:

1. creates the **employee record** with the work email HR supplies (no login yet; HR grants one later, see [Authentication](/security/authentication)), taking department, position, location, employment type and manager from the opening;
2. creates an **onboarding request** for the new joiner (personal, contact, addresses, emergency contacts, identity documents) so they can complete their details once they have a login (see [Employees](/modules/employees));
3. closes the opening as "Filled" when the last seat is taken;
4. notifies the referrer, if any.

## The public careers page

HR can publish selected openings on a public page without any sign-in. It is off by default. Setup is in the HR screen **Recruitment, Careers page**.

**Company settings** (`careers_settings`): enabled or not, headline, introduction, "how to apply" note, a contact email and whether to show the pay range. **Per opening** (`careers_openings`): a "publish" switch and a **public description** written for applicants (at least 20 characters to publish; it is separate from the internal description so internal notes are never exposed). Only openings that are both published and still `open` appear. Changes are audited (`CAREERS_PAGE_SAVED_ON/OFF`, `CAREERS_OPENING_PUBLISHED/UNPUBLISHED`).

Public routes, under `/api/v1/public/careers/<company-slug>`:

| Route | Returns |
|---|---|
| `GET /:slug` | Company heading and the list of published openings |
| `GET /:slug/openings/:id` | One opening, with structured data |
| `GET /:slug/feed.xml` | A job feed in the common job-board XML layout |
| `POST /:slug/openings/:id/apply` | Submit an application (multipart form, optional CV) |

The web pages are `/careers/<slug>` and `/careers/<slug>/<openingId>`, outside the signed-in app shell.

**What is public and what is not.** The shape returned contains no company id and no internal fields. The reason for the post is hidden except for three kinds candidates should know about (temporary cover, seasonal, project contract); who is being replaced is never shown. Pay is shown only if the company switched it on. Anything that is not public (unknown company, careers switched off, recruitment not in the plan, opening not published or not open) answers the **same generic 404**, so an outsider cannot tell a missing company from a disabled page. Successful list and detail responses are cacheable for 60 seconds; errors are never cached.

### Job feed and structured data

The opening page includes **JSON-LD** structured data of type `JobPosting` (title, description, date posted, employment type, hiring organisation, location, optional salary and the page URL), which is what Google for Jobs reads. `feed.xml` lists every published opening (title, date, reference number, URL, company, city, job type, category, description) for job boards and aggregators that read feeds. The web page injects the JSON-LD into the document head. A company logo is included only when it is a normal web address, not an embedded data image.

### LinkedIn share

The public opening page and the HR careers screen each have a **Share on LinkedIn** link. It opens LinkedIn's standard sharing address with the opening's public URL; no LinkedIn account, token or API is connected, and MarichiHR does not post on anyone's behalf.

> **Not built yet:** automatic posting to LinkedIn or any job board, and a LinkedIn "Apply" integration. The feed is a standard file that partners may read once they approve it; MarichiHR does not push to them.

### Protections on the public application form

The form accepts input from strangers, so the server defends every step:

- **Honeypot.** A hidden "website" field that people never fill; if a bot does, the server answers a normal success and stores nothing.
- **Too fast.** The form sends the time it was opened; a submission under 3 seconds is refused (`TOO_FAST`).
- **Validation.** Names, a real-looking email, an optional phone, a message up to 2,000 characters and a required consent box. Text from outsiders has tags and control characters removed.
- **CV checks.** PDF, DOC or DOCX only, up to 5 MB, one file. The declared type, the file extension and the file's own first bytes (its "magic number") must all agree, so a renamed executable is refused. Files go to private storage under a random name; if storage is not configured the applicant is told they may apply without a CV.
- **Rate limits** (counted only for genuine attempts, so a typo does not use one up): 5 applications per connection per hour, 3 per email address per day, 60 per company per hour. These counters live in Redis and answer 429.
- **No information leaks.** If the same person applies again to the same opening, no second candidate is created and the applicant is told "received", exactly as for a first application; HR sees a note on the existing candidate (`CANDIDATE_APPLIED_AGAIN`).

After a successful application, HR and the hiring manager are notified, the applicant receives the "application received" email, and both are audited. The follow-up runs after the response, so a mail problem never fails an application.

## Notifications

`recruitment.opening_requested`, `recruitment.opening_decided`, `recruitment.referral`, `recruitment.referral_hired`, `recruitment.interview`, `recruitment.feedback` and `recruitment.application` (see [Notifications](/architecture/notifications)).

## Jobs

No scheduled job serves recruitment. Interviews and offers are not reminded automatically.

## Limits

- There is no resume parsing, scoring or automatic ranking.
- Offer letters are an email template, not a generated document, and acceptance is recorded by HR, not by the candidate through a link.
- The careers page has no candidate account, status tracking or talent pool for applicants.
- Hiring creates the employee but not their contract or pay; HR adds those separately (see [Employees](/modules/employees) and [Payroll overview](/payroll/overview)).
