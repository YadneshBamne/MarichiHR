---
title: Employees
description: The people records of MarichiHR, covering the directory and profile, how people are created, edited, archived and reinstated, the organisation structure, documents, custom fields, bank-detail checks, logins and bulk imports.
order: 2
---

**In short.** The Employees module is the single source of truth about who works in a company: their record, where they sit in the organisation, who they report to, how they are paid (the *method*, not the salary), what documents are on file, and whether and how they can sign in. Almost every other module reads from it. It is built so that a mistake in a form is refused with a clear message instead of ending as a wrong payslip months later, and so that the sensitive parts (bank account, ID numbers, pay) are visible only to the people who need them.

## The concepts

| Concept | What it is |
|---|---|
| **Employee** | The person's employment record: employee code, name, work email, department, job position, manager, location, employment type and status, joining date. |
| **User** | The person's *login*. An employee and a user are separate records: a new employee has **no login** until HR grants one. |
| **Org unit** | A node in the company tree: `entity`, `division`, `department`, `team` or `location`, with an optional cost centre and country. |
| **Job position** | A title that belongs to an org unit (with an optional code and grade band). |
| **Work location** | A place with address, country and optional latitude, longitude and geofence radius (used by [Attendance](/modules/attendance)). |
| **Position history** | A dated log of department, position, manager, location and employment-type changes, so "who was this person's manager on 3 March?" has an answer. |
| **Record** | The wider profile: personal and contact details, addresses, family, emergency contacts, education, previous employment and identity documents. |

Everything is scoped by company: every query carries the company id, and a record from another company answers 404, never 403. See [Multi-tenancy](/architecture/multi-tenancy).

## Who can see and do what

| Role | Directory and profiles | Writes |
|---|---|---|
| Employee | Their own profile and the org chart (public fields). They cannot list the directory. | Their own skills, resume lines and any record field the company lets employees edit. |
| Manager | Their reporting subtree (direct and indirect reports). | Nothing on the records of others. |
| HR admin | Everyone in the company, or only their departments if they are an *HR Business Partner*. | Employees, org structure, documents, positions, access. |
| Payroll admin, compliance officer | Directory and profiles for payroll purposes. | Payroll admins verify bank details. |
| System admin | As configured. | The only role that may grant or remove the powerful roles (see below). |

Two rules are worth stating plainly because they surprise people. **HR admins never see pay**: salaries, contracts and payslips belong to payroll admins, and the employee response omits the `contracts` field for anyone who is not the person, a payroll admin or a compliance officer. And an employee's own access is checked on every call by `canAccessProfile`: self, a system or payroll admin, an HR admin *in scope*, or someone higher in that person's reporting line. See [Roles and permissions](/security/roles-and-permissions).

### HR Business Partners

An HR admin can be limited to certain departments (`hrScopeUnitIds` on their login). Such a Business Partner gets the directory, profiles, bank details and approvals for people in those departments only, and no company-wide reports or dashboard. The limit is applied to list queries and to every write (`assertInHrScope`). Only a system admin can set it, and nobody can limit their own access.

## Directory and profile

`GET /api/v1/employees` returns a page of people with filters for text search (name, code, phone), department (including sub-departments unless `subUnits=0`), employment type, employment status, active or archived, and sorting by name, hiring date, department or code. A manager's list is automatically restricted to their reporting subtree. `GET /employees/export` returns the same list as CSV with the caller's own filters and scope; it never contains pay, bank or ID numbers, includes work mobile numbers only for HR and payroll, and neutralises spreadsheet formulas (a cell starting with `=`, `+`, `-` or `@` is prefixed with an apostrophe).

`GET /employees/:id` is the profile and `/employees/:id/360` is the profile with the related areas gathered in one call. The response is shaped for the viewer: bank fields are shown to the person, HR and payroll admins only, the *evidence* of a bank check (what it was checked against, proof files) only to payroll admins and compliance officers, and the account number is **never** returned, only `bankAccountLast4`.

## Creating a person

`POST /employees` takes a name, a work email, a department, a joining date and an employment type (a code from the company's *employment type* master list); manager, position, location, legal entity, pay group and personal details are optional. The service does the following in **one database transaction**:

1. creates the **login record** with no password and the base `employee` role;
2. creates the **employee record** with the next employee code (`EMP0007` style, from a per-company counter that heals itself if a code was used outside the counter);
3. writes the first **position history** row ("Joined");
4. creates a **zero leave balance** for every active leave type;
5. records an `employee.created` domain event.

If the company has the Leave app, opening leave balances are then credited in the background. The audit log records `EMPLOYEE_CREATED`.

### Validation that matters

The rules live in one file, `employees.rules.ts`, and are used by add, edit, the bulk import and resume lines, so every route refuses the same bad value with the same plain 400:

- **Dates** must be real calendar dates in `YYYY-MM-DD` form (`2026-02-30` is refused). The joining date cannot be before 1950 or more than a year ahead. The date of birth must be a past date, giving an age of at least 14 and at most 100.
- **Names** cannot be blank; inner spaces are tidied; at most 80 characters.
- **Phone numbers** are 7 to 15 digits with an optional leading `+`; spaces, dashes, dots and brackets are tidied away. A number can belong to **one active person only** (409 otherwise).
- **Master lists**: gender, nationality, relationship, employment type and similar values must come from the company's master lists (see [Data model](/architecture/data-model)).
- **Every id the client sends must belong to the same company** (`assertRefsInTenant`): a department, manager, location, legal entity or pay group from another company is "not found".
- **The company's form rules**: HR can mark any standard field as mandatory, optional or hidden, and mandatory fields are enforced on create.
- **Duplicate email** is a 409, enforced by a unique index as well as by a check.
- **Manager loops** are refused: nobody can be their own manager, nor be managed by someone who reports (directly or indirectly) to them, nor by a person who has left.
- **Status is never typed in.** `employmentStatus` changes only through Terminate, Reinstate, Confirmation or an exit; trying to send it in an edit is rejected.

An archived person cannot be edited. They must be reinstated first.

## Organisation structure

- **Org units** form a tree. A unit cannot be its own parent or moved under one of its own sub-units, two active units with the same name under the same parent are refused, and a unit with active people or active sub-units cannot be archived.
- **Job positions** and **work locations** are archived rather than deleted, and cannot be archived while active people use them.
- **Position changes** (`POST /employees/:id/position`) take an effective date and a reason. A change dated today or earlier is applied at once; a future-dated one is stored and applied by the nightly `position-changes` job. A change cannot predate the joining date.
- **The org chart** (`GET /employees/org-chart`, cached ten seconds) shows the reporting tree with public fields only. It has a group for people not yet in a department and marks the head of the company. In the browser it supports wheel and pinch zoom, drag to pan and a Fit button.

## The wider record, documents and custom fields

The standard record is described by a catalogue of fields grouped in sections (personal, contact, job, addresses, family, emergency contacts, education, previous employment, identities). For each field a company decides, in the **form builder** (`/employees/form-settings`), whether it is *display*, *mandatory* or *hidden*, and whether employees may edit it themselves. A few fields (names) are locked as always required. Sensitive fields (date of birth, marital status and so on) are visible only to the person and HR.

- **Custom fields** (`/employees/custom-fields`, HR only) add company-specific data of type text, number, date, yes/no or a list; values are validated against the type.
- **Identity documents** (ID, passport and similar numbers) are stored per type, one of each type per person; a number that already belongs to someone else is refused. Numbers are masked, and **revealing** one is a separate, audit-logged call. HR verifies identities, and nobody verifies their own.
- **Documents** are uploaded files (PDF, JPG, PNG, WebP or Word; type is checked from the file's own bytes, not its name; up to 10 MB; up to 50 at a time for bulk upload). They are kept in object storage, each document has a category, optional expiry date and a visibility of *employee* or *HR only*. Every download is a short-lived (60-second) signed link and is audit-logged. The nightly `document-expiry` job reminds the person and HR 30 days before, 7 days before and on the day a document expires.
- **Skills and resume lines** can be edited by the person and by HR.

## Profile requests (onboarding and data requests)

HR can ask a person for sections of their record (`POST /profile-requests`): personal details, contact, addresses, emergency contacts, family and nominees, education, previous employment, identity documents and documents. The person fills a section in and submits it (a section with nothing in it cannot be submitted); HR accepts it or sends it back with a note. While a section is open the person may edit it even if the company's form normally keeps it for HR. Requests can be cancelled, are refused if empty or duplicated or due in the past, and `request-reminders` sends a reminder the day before the due date and weekly while it is overdue. Hiring a candidate in [Recruitment](/modules/recruitment) opens one of these requests automatically.

> **Note:** Changes an employee makes to fields they are allowed to edit are saved directly. There is no separate "approve every profile edit" queue; approval applies to the requested sections above, to nominee and identity verification, and to bank details.

## Bank details and how people are paid

Bank details follow a **maker-checker** rule. HR or a payroll admin enters them (`PATCH /employees/:id/bank`); the bank name must be one on the company's Bank list, the account number must be 6 to 34 digits, and saving **resets** verification. The account number is encrypted with AES-256-GCM before it is stored, only the last four digits are ever returned, and the audit log holds the bank name and last four digits, never the number. A **different** person with payroll permission must then verify (`POST /employees/:id/bank/verify`, or verify-all, which skips the ones the caller entered): the system refuses with 403 if the verifier is the person who last entered the details. The checker records what they compared the details with (bank letter, statement, cheque, bank confirmation or other) and may attach a photo or PDF proof (up to 5 MB), which belongs to the account number on file and stops showing when the number changes.

Payroll can also pay by **mobile money** or **cash**: `PATCH /employees/:id/payment` records the method, and for mobile money the network and number (stored encrypted, last four shown, checked by a second payroll admin before use). A change notifies the person and the payroll admins. See [Payment methods and files](/payroll/payment-methods-files).

## Login and access

A new employee has no login. HR or a system admin grants one on the profile (*Login and access*) with `PUT /employees/:id/access`:

```json
{ "roles": ["employee", "manager"], "loginEnabled": true, "password": "generate" }
```

The temporary password is returned **once** and the person must change it at first sign-in (`mustChangePassword`). The first time someone is given a password they also get a welcome email with a link to choose their own. Roles, a new password and disabling the login all **end the person's sessions immediately**, including access tokens, rather than waiting for them to expire. `POST /employees/access/bulk` issues credentials sheets for up to 500 people.

Rules enforced on the server:

- Only a **system admin** can add or remove the `system_admin`, `compliance_officer` and `payroll_admin` roles, change the password or login of someone who holds them, or set an HR Business Partner's department scope.
- Nobody can remove their own admin role, disable their own login, limit their own access or set their own password here (that is done from the Security page).
- A person who has left cannot have their login enabled.
- A password must have at least 10 characters, a letter and a number.

## Archive, reinstate and terminate

**Archive** (`POST /employees/:id/archive`) ends a person's employment record: a reason is required; their last working day defaults to today; they cannot archive themselves or the last administrator; and if people report to them a **new manager must be named** for those reports (checked for loops). The service moves the reports, records the history, sets the status to *terminated*, revokes every refresh token, switches the login off and records `EMPLOYEE_ARCHIVED` and a domain event.

When the company has the Exits app, the web app's *Terminate* button hands over to the exit workflow (`/exits?initiate=<id>`) instead, so clearance and final settlement happen. See [Exits](/modules/exits).

**Reinstate** (`POST /employees/:id/reinstate`) brings an archived person back as active. Their login deliberately **stays off**; HR turns it on again under Login and access, and adds a new contract if the person is paid through payroll.

## Bulk import and export

- `POST /employees/import` loads up to 1,000 rows (columns such as `employee_id`, `first_name`, `work_email`, `hire_date`, `department`, `job_title`, `manager`, `employment_type`). It is **all-or-nothing** and has a `dryRun` mode that checks the file without saving. It can create missing departments and positions and grant logins.
- `POST /employees/import/:type` loads data for people already present: `leave_balances`, `bank_details` or `contracts` (up to 2,000 rows), each requiring the permission its own screen needs. Bank details loaded this way follow the same maker-checker verification.
- `GET /employees/export` is the CSV described above.

## Notifications and jobs

Notifications: a person is notified when HR requests details (`profile.request`), when a section is returned with a note, when their details are complete and when they are due or overdue; the requesting HR user is told when a section is submitted; document expiry reminders go to the person and HR; and a welcome email is sent when a login is first granted. Jobs: `position-changes` (01:10 UTC), `document-expiry` (06:00 UTC), `request-reminders` (05:15 UTC), `contracts` (01:00 UTC, see [Payroll overview](/payroll/overview)). All are described in [Events and jobs](/architecture/events-and-jobs).

## API areas

`/api/v1/employees` (directory, profile, access, bank, archive, imports, org chart, org units, job positions, work locations, skills, resume, documents, record, identities, position), `/api/v1/profile-requests`, `/api/v1/employees/form-settings` and `/custom-fields`.

## Limits

- Position changes and the reporting line are held per person; **two-week rotating calendars** are treated as a single repeating week by absent marking.
- Sensitive document and identity numbers rely on storage being configured; without it, uploads answer 503.
