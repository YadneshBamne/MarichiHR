---
title: Alumni portal
description: A restricted login for former employees, so they can download the documents HR filed for them and ask for letters, and nothing else.
order: 13
---

**In short.** When someone leaves, their normal login ends (see [Exits](/modules/exits)). If the company has the Alumni portal, HR can choose to give that person a special, very limited login. With it the former employee can see their basic record, download documents HR has marked as visible to them (an experience letter, a relieving letter) and ask HR for a new letter. They cannot open anything else in the product. It is off by default for every person and only HR can switch it on.

## Who uses it

| Person | What they can do |
|---|---|
| HR admin or System admin | See everyone who has left, switch alumni access on or off, see and answer letter requests. |
| Former employee with alumni access | See their own record, edit their contact details, download visible documents, request letters. |

The portal is an **add-on feature** (`alumni`, see [Plans and apps](/architecture/plans-and-apps)): a company buys or is granted it on top of its plan. It exists only in the MongoDB API (the production system). Routes are under `/api/v1/alumni`, behind the feature gate.

## How access is granted

```mermaid
sequenceDiagram
    participant HR
    participant API
    participant Alumni as Former employee
    HR->>API: POST /alumni/employeeId/enable
    API->>API: set role alumni, new random password, must change
    API-->>HR: email and temporary password, shown once
    HR->>Alumni: passes the password on, outside the system
    Alumni->>API: signs in, changes password
    Alumni->>API: asks for letters, downloads documents
```

`POST /alumni/:employeeId/enable` can only be used on a person whose employment status is `terminated` and who still has a user account. It does the following in one go:

1. Makes sure the company has a system role called `alumni`.
2. Replaces **all** the person's roles with that single role. Whatever they were before (employee, manager, anything) is removed.
3. Reactivates the user, sets a freshly generated random password (hashed with bcrypt), forces a password change at first sign-in and switches two-step sign-in off, so the person can get in with the password they are given.
4. Revokes the person's existing refresh tokens.
5. Records the access (`alumni_access`: enabled by, enabled at, active) and writes an `ALUMNI_ENABLED` audit entry.

The temporary password is returned in that one response and shown once; the system does not email it. HR has to pass it on by a channel of their choosing. `POST /alumni/:employeeId/disable` turns the user off, revokes all tokens and marks the access disabled (`ALUMNI_DISABLED`). HR can enable again later; the new password replaces the old one.

Normally the sign-in of a terminated employee is refused ("Account has been deactivated"). The sign-in code makes one exception: a user whose every role is `alumni` may sign in even though they are terminated.

## What the restriction really is

The limit is not only a menu that hides things. It is enforced on every request in the authentication middleware:

- A token whose role list is exactly `["alumni"]` may call only three route prefixes: `/api/v1/alumni`, `/api/v1/auth` (sign-in, password change, profile) and `/api/v1/notifications` (the bell). Every other API answers **403 `ALUMNI_RESTRICTED`**, whatever permissions the role might have.
- The `alumni` role carries no permission in the role-permission table, so even a route added carelessly in future would not open for it.
- Alumni are not asked to accept company policies (the policy block that applies to employees is skipped).
- The portal endpoints for the former employee check that the caller really is alumni-only (`403` otherwise) and that their access record is still active, so disabling access takes effect even if a token is still valid for a short while (tokens are also revoked at disable).
- Every query is bound to the access record's own company and employee id. A former employee cannot name another person's id; there is no parameter for it.

See [Roles and permissions](/security/roles-and-permissions) for how the role model works in general.

## What the former employee can do

| Endpoint | Meaning |
|---|---|
| `GET /alumni/me` | Name, employee code, hire date, last working day, department, position and their contact details. |
| `PATCH /alumni/me/contact` | Update a personal email (validated) and phone (up to 30 characters). Nothing else can be edited. |
| `GET /alumni/me/documents` | Documents on their record that are active and have visibility `employee`. |
| `GET /alumni/me/documents/:id/download` | A signed storage link that is valid for 60 seconds. Each download is written to the audit log (`DOCUMENT_DOWNLOADED`, via alumni). |
| `GET /alumni/letters`, `POST /alumni/me/letters` | See their own letter requests; ask for a new one. |

A letter request has a type (`experience`, `relieving`, `salary_certificate` or `other`) and an optional note of up to 500 characters. Asking twice for the same type while the first is still waiting is refused (409). All HR admins receive a notification that a former employee asked for a letter.

## How HR handles letters

HR sees the list of everyone who has left, with an access state of `enabled`, `disabled` or `none`, the last working day taken from the exit record, and the count of pending letter requests (`GET /alumni`; capped at 500 people per call).

The portal never generates a letter itself. HR **issues** a request by pointing at a document that already exists on the person's record:

1. HR uploads the letter under the person's Documents (see [Employees](/modules/employees)), with visibility "employee".
2. HR opens the request and picks that document (the picker lists only that person's visible documents).
3. `POST /alumni/letters/:id/issue` links the document, marks the request `issued` and notifies the former employee ("Your letter is ready"). If the document does not belong to that person, is archived or is not visible to the employee, HR gets a 400 telling them to upload it first.

HR can instead **decline** with a note of at least 3 characters; the person receives the note. A request that was already answered cannot be answered again (409). Both actions are decided with a conditional update, so two HR people clicking at once cannot both win. Issuing is audited as `ALUMNI_LETTER_ISSUED`.

> **Note:** the notifications to alumni are written as in-app notifications (the bell inside the portal). The portal does not send email to the former employee's contact address.

## Link with the exit flow

When an exit settlement is paid and the company has the Alumni portal, HR receives a notification "give them alumni access?" with a link to the Alumni page (`exit.alumni_available`). Nothing is switched on without HR's click. See [Exits](/modules/exits).

## Data and privacy notes

- Only documents that HR has explicitly marked visible to the employee can be seen. Internal HR documents stay hidden.
- Pay data is not available through the portal. A "salary certificate" is a letter HR chooses to issue as a document, not a live view of pay.
- Access can be removed at any time; the record of who enabled and disabled it stays in the audit log (see [Audit log](/security/audit-log)).
- The former employee's data is otherwise handled under the same retention and privacy rules as other employee data (see [Data protection](/security/data-protection)).

## Limits

- Add-on feature, MongoDB API only.
- HR must pass the temporary password on manually; there is no emailed invitation or self-service reset for alumni at this time.
- Letters are not auto-generated; HR attaches an existing document.
- Former employees see no payslips, tax certificates or pay history through the portal.
- A person can be given alumni access only after their record is marked terminated (which the exit settlement payment does).
