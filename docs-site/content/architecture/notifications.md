---
title: Notifications
description: How MarichiHR tells people things - the in-app bell, email, WhatsApp, text and phone alerts - and how the server, the company and the person together decide what is sent.
order: 9
---

**In short.** Every important event produces a notification. It always appears in the person's in-app **bell**. In addition it can go out by **email**, **WhatsApp**, **text message** and **phone (web push) alert**, but only when three parties agree: the server offers the channel, the company uses it for that kind of message, and the person has not turned it off. The decision is written down for every message, so HR can see afterwards what was sent and, if it was not sent, why.

## The pieces

All notifications go through one function, `notify()` in `infrastructure/notifications/notify.ts`. A caller gives it a company, a list of people, a type such as `leave.request.approved`, a title, a body and an optional link to the page in the app. For each person it:

1. looks the person up (inside the company, active users only),
2. skips them if this exact event was already notified (rows are unique on event id, person and type, so a retried event never notifies twice),
3. writes the **bell row** in the `notifications` collection,
4. for each channel, decides whether to send (below) and sends,
5. stores the outcome of every channel on the same row, in a list called `deliveries`.

A transport that fails never stops the others and never loses the bell row. Most notifications are produced by event handlers (see [Events and jobs](/architecture/events-and-jobs)) or by scheduled jobs.

## Channels

| Channel | How it is sent | Needs |
|---|---|---|
| **Bell** | A row in the database, shown in the app's bell and tray | nothing; always on |
| **Email** | The configured email transport (below) | `NOTIFY_CHANNELS` includes `email` and an email transport is configured |
| **WhatsApp** | An approved message template, through **Marichi Talks** campaigns (`WHATSAPP_PROVIDER=marichitalks`, key `MARICHITALKS_API_KEY`) or directly through Meta's WhatsApp Cloud API (`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`) | `NOTIFY_CHANNELS` includes `whatsapp`, the provider key, a valid mobile number, the person's consent |
| **Text message (SMS)** | The company's own SMS provider, connected in Settings > Connections (the message is the headline plus the page address, at most 300 characters) | `NOTIFY_CHANNELS` includes `sms`, a connected provider, the company switch on |
| **Phone alert (web push)** | Browser and phone push to devices the person registered | `PUSH_ENABLED=true` and VAPID keys |

## The three-way decision

The server decides which channels **exist**; the company decides which it **uses**; the person decides for **themselves**. A message goes out on a channel only when all three allow it. This is the `decide()` function in `notify.settings.ts`, and it is covered by a self-check and by `mongo-notify.test.js`.

```mermaid
flowchart TD
    N[Notification created] --> B[Bell row always written]
    N --> S{Server offers the channel?}
    S -- no --> X1[Not attempted]
    S -- yes --> C{Company uses it for this kind?}
    C -- no --> X2[Skipped with reason]
    C -- yes --> P{Person allows it?}
    P -- no --> X3[Skipped with reason]
    P -- yes --> Q{Quiet hours?}
    Q -- yes, not email --> H[Held until morning]
    Q -- no --> SEND[Send]
```

**Server level.** `NOTIFY_CHANNELS` is a comma-separated list (default `email`). A channel not in the list is never attempted. The sandbox company is special: its notification settings are forced off for all channels, so it never contacts anyone (see [Sandbox](/operations/sandbox)).

**Company level** (Settings > Notifications, HR and System admins only). Each company stores its own choices:

- a main switch per channel (email defaults on; WhatsApp, text defaults off; phone alerts on),
- one switch per **kind of message** for email and for WhatsApp,
- a monthly WhatsApp limit (default 2000). At 80% of the limit the admins get a notification; at the limit WhatsApp stops until next month while email and the bell continue,
- quiet hours (default 21:00 to 07:00 in the company's time zone).

**Person level** (the person's notification preferences). Preferences are stored per **category** and channel. People opt *out*: everything is on unless they turn it off. Categories:

| Category | Covers | Mandatory |
|---|---|---|
| Approvals and requests | leave, attendance, expenses, pre-approvals, overtime | no |
| Pay | payslips, salary revisions, incentives, final settlement, tax | **yes** |
| Goals and reviews | goals, appraisals, probation | no |
| People and records | profile requests, documents, contracts, hiring, exits | no |
| Policies | new policies to read | **yes** |
| Workplace | announcements, grievances, helpdesk, forums, kudos, timesheets, field tracking | no |
| Reminders and other | everything else | no |

"Mandatory" means email and phone alerts for pay and policies cannot be turned off by the person. **WhatsApp is always the person's own choice**, even for pay: it additionally needs their recorded consent. **Text messages cost money**, so a person receives them only for categories they explicitly ticked.

## The 15 message kinds

Company switches for email and WhatsApp are per *kind*, and there are 15 kinds. They are the same list for both channels:

| Kind | Meaning | WhatsApp default |
|---|---|---|
| Something is waiting for approval | requests that need a decision | on |
| Leave decisions | approved, declined, changed | on |
| Payslip is ready | payslip can be opened | on |
| Attendance alerts | marked absent, clock-in problems | on |
| Grievance case updates | **only the case number is sent, never the subject** | on |
| Documents and contracts | about to expire | on |
| Expense claims | approved, refused, paid | on |
| HR requests | helpdesk replies and status | on |
| Other pay updates | salary changes, declarations, awards | off |
| Policies to read | new policy | off |
| Tasks and reminders | something to do | off |
| Company news | announcements, community | off |
| Hiring news | interviews, applications | off |
| Exit tasks | clearances, settlement | off |
| Everything else | any other notification | off |

"On by default" for WhatsApp follows Meta's rule that Utility messages are sent, while promotional-looking ones need a deliberate choice. Email kinds all default on. A notification type is mapped to a kind by its name prefix (for example `leave.` or `payslip.released`), so a new notification type automatically falls under a kind.

## Quiet hours

Quiet hours apply to WhatsApp, text and phone alerts, **not** to email or the bell. A message that arrives during quiet hours is not dropped: its delivery is recorded as `held` with the time it may go out. The `notify-held` job runs every 10 minutes and sends held messages once the hours end, after re-checking that the company and the person still allow it. A held message more than a day old is dropped as too late.

## Email

### Transports

`EMAIL_TRANSPORT` chooses how email leaves the server:

| Value | Meaning |
|---|---|
| `log` (default) | Nothing is sent; a line is written to the server log. Safe for local work and tests |
| `smtp` | An SMTP relay (Mandrill's SMTP by default) using a pooled client with 10 to 20 second timeouts, so a blocked connection never holds up other messages |
| `mandrill` | **Mandrill over HTTPS** (`messages/send`), using the same account and key. This is the transport meant for the Railway host |
| `resend` | The Resend service |

Why `mandrill`? The production host (Railway's plan in use) **blocks outbound SMTP ports** such as 587, so SMTP connections hang. Sending the same message through Mandrill's HTTPS API goes over port 443, which is open. The key is `MANDRILL_API_KEY`, or else `SMTP_PASS` (a Mandrill SMTP password is an API key). A rejected or invalid recipient is reported as a failure; "sent" and "queued" count as success. The sending domain has SPF, DKIM and DMARC records in place.

### The email template

Every email is rendered by one function, `renderEmail`: a plain greeting with the person's first name, the headline in bold, the message, and a **button** ("Open in MarichiHR") that links to the exact page, built from `APP_URL` (or `CLIENT_URL`). A text version is included. All text is HTML-escaped. A small footer explains that the person can change this under notification settings. Welcome and password-reset mails use the same template with their own button and footer; "raw" mode sends a letter exactly as written, without greeting or button.

### Made-up addresses are never emailed

Test and demo people use made-up addresses (ending `.example`, `.invalid`, `.test`, `.localhost`, or at `example.com`, `.org`, `.net`). The email transport silently skips these and logs "skipped made-up address". The mail provider therefore never sees a bounce from demo data, which protects the sender reputation of the real domain.

## WhatsApp templates

WhatsApp only allows a business to start a conversation with a pre-approved **template**. MarichiHR maps every notification type to one of 10 templates (version 1) by name prefix, with a catch-all "general update". A template has a body with `{{1}}` the person's first name and `{{2}}` a one-line detail.

- **Version 1** has no button. To make the message useful, the page address is appended to the detail so WhatsApp shows a tappable link (`WHATSAPP_LINK=off` turns that off).
- **Version 2** (`WHATSAPP_TEMPLATES=v2`, names ending `_v2`) has a header, the page address as a third value `{{3}}`, a footer "MarichiHR" and a fixed **button**. It adds five more templates (hiring, documents, exits, expenses, helpdesk), which is why the 15 kinds exist. Because Meta does not allow a deleted template name to be reused for 30 days, version 2 uses new names and is switched on only after approval.
- Meta's rules are applied before sending: variables contain no new lines or tabs, no more than three spaces in a row, and bodies never start or end with a variable.
- Grievance messages carry **only the case number**.

## The delivery log

Each notification row has a `deliveries` list: one entry per channel with a status (`sent`, `failed`, `skipped`, `held`, `attachment_failed`), the time, and a plain-words reason or error. HR and System admins read it in Settings > Notifications, backed by `GET /api/v1/notification-settings/log` (last 30 days, up to 200 entries, filter by channel or status). Related tools in the same screen: `POST /notification-settings/test` sends a test message to the admin's own email or mobile; `GET /notification-settings/numbers` lists mobile numbers WhatsApp cannot use and proposes fixes (for example adding the country code), which HR approves with `POST /numbers/fix`; and `GET /api/v1/system/email-check` (System admin) shows which email settings exist, never their values, and checks the transport login without sending.

## Limits

- Only the MongoDB API has company-level notification settings. The Postgres code path ignores them.
- Delivery to the provider is recorded, not delivery to the phone or inbox: "sent" means the provider accepted it.
- Text messages depend on the provider the company connects; MarichiHR does not supply one.
- Web push needs a one-time setup of keys and each person turning it on per device.
