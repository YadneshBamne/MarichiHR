---
title: Reports, KPIs and the audit export
description: The ready-made reports, the custom report builder, saved reports and who can see them, the success KPIs, spreadsheet-safe CSV exports and the audit log export.
order: 14
---

**In short.** The Reports area gives HR, Payroll, Compliance and managers a set of ready-made reports (headcount, attendance, leave, payroll, expenses, attrition and more), a **builder** where HR picks the employee columns and filters they want and saves the result, a small set of success KPIs, and CSV downloads of all of it. Every report is computed for the signed-in person's company only and shaped by their role: a person never gets a column or a report their role would not let them open elsewhere. Pay figures are recorded in the audit log each time they are opened.

## Where it sits

Reports are served from `/api/v1/reports`. The code is shared by both database modes; on MongoDB it runs on the Prisma-compatible data layer (see [Two database modes](/architecture/two-database-modes)). All queries carry the company id (see [Multi-tenancy](/architecture/multi-tenancy)).

Every report has the same shape: a **title and subtitle**, **summary tiles**, **one chart** (a list of bars), a **table** (columns with a type: text, number, money, hours, date or percent, plus rows), and sometimes a currency. The web app draws the tiles, chart and table from that single structure, and the CSV export is produced from the same table, so what you download is what you saw.

## Who can see what

| Report key | What it shows | Roles |
|---|---|---|
| `headcount` | People on the books by department, office or employment type, with joiners, leavers, average tenure | HR admin, System admin, Compliance |
| `attendance` | A month: working days, present, half days, absent, on leave, late arrivals, hours, attendance % | The three above, and **managers for their own reporting line** |
| `leave` | Balances per person and leave type; days taken in a period; requests waiting | The three above, and managers for their own team |
| `attrition` | Who left, why, tenure, and the attrition rate over a period | HR admin, System admin, Compliance |
| `payroll` | Gross, deductions and net pay per person for one payroll cycle | Payroll admin, Compliance |
| `payroll_consolidated` | Paid runs in a period grouped by legal entity and currency, converted to the company currency with the company's own FX rates | Payroll admin, Compliance |
| `leave_liability` | What unused encashable leave would cost to pay out today (days x monthly wage / 30) | Payroll admin, Compliance |
| `expenses` | Claims in a period by category, person and status | HR admin, System admin, Compliance, Payroll admin |

`GET /reports` returns only the catalogue the caller may open, so the menu never shows a report that would answer 403. A manager's people-level reports are limited to their reporting subtree (the manager's team, including indirect reports).

Two further rules apply on top:

- **HR Business Partners** (an HR admin limited to certain departments) are refused all of Reports, because reports cover the whole company. Payroll, Compliance and System admins keep theirs.
- **Pay belongs to Payroll.** The `payroll`, `payroll_consolidated` and `leave_liability` reports are not open to HR admins. This matches the rule across the product that HR never sees others' pay (see [Roles and permissions](/security/roles-and-permissions)).

The consolidated payroll report deserves a note. Each payslip is converted at the FX rate in force on the last day of its pay period (the latest rate on or before that date). If a currency has no rate, that row is left blank in the converted columns and carries a note telling the user which rate to add, rather than silently using a wrong number; the totals only include rows that could be converted.

## The report builder

The builder lets a person assemble their own employee report without a developer. It can be used by HR admins, System admins, Compliance officers and Payroll admins.

**Columns.** About thirty standard employee fields in groups (Basics, Job, Dates, Personal, Pay), plus every active **custom field** the company defined on the employee record (keyed `custom:<key>`). Values that come from master lists (gender, nationality, cost centre, exit reason and so on) are shown as their labels, not codes. The **Pay** columns (monthly wage, annual cost to company, currency, salary structure) are offered **only to Payroll admins**; for anyone else they do not exist in `GET /reports/builder/fields`, and asking for one is a 400.

**Filters.** Status (active, exited or all), departments, offices, employment types, and a hire-date range.

**Grouping.** Optionally group by any field marked groupable (department, job title, manager, office, employment type, status, and list-type custom fields). A grouped report shows a count per group instead of individual people.

**Preview and size.** `POST /reports/builder/preview` runs a definition without saving it. A run loads at most **5,000 people**. When the cap is reached the on-screen subtitle says "first 5000 people". The CSV file itself carries no such note, so for larger companies the export is the first 5,000 people only.

The definition is validated with a strict schema (name 2 to 80 characters, 1 to 40 columns, filters whitelisted), so unknown keys are rejected.

## Saved reports and who sees them

A saved report stores only the **definition** (name, columns, grouping, filters), never the result data. Results are always computed fresh at the moment it is run.

- **Anyone allowed to build reports sees the list of the company's saved reports**, with the owner's name. They are not private to the creator.
- **Only the creator, or a System admin, can edit or delete one** (a delete archives it). Others get 403 `NOT_YOUR_REPORT` and are offered **Make a copy**, which creates a report of their own named "Copy of ...". The copy keeps only the columns the copier is allowed to use.
- **A saved report runs with the viewer's permissions, not the author's.** If a Payroll admin saves a report with a wage column and an HR admin runs it, the wage column simply drops out for the HR admin. If nothing is left the run is refused. This is the protection that stops a saved report from being used to leak pay.

## KPIs

`GET /reports/kpis?days=90` (7 to 365 days) returns a handful of measures over the period. HR and System admins get the people measures; Payroll, System admins and Compliance get the pay measures; a person with both gets both.

| Group | Measures |
|---|---|
| Leave | How many requests were decided, average hours to the first decision, share decided within 24 hours |
| Adoption | Users with a login, users who signed in during the last 30 days, percentage |
| Attendance | Active employees and how many clocked in during the last 30 days |
| Policies | Percentage accepted and number overdue (from the policy module) |
| Attrition | Leavers in the period and as a percentage of headcount |
| Payroll | Runs paid, average days from opening to paid, average days after the period end |
| Expenses | Claims paid and average days to pay |

## Exports

Every ready-made report has `GET /reports/<key>/export`; every saved report has `GET /reports/builder/saved/:id/export`. Both return UTF-8 CSV with a byte-order mark so Excel opens accents and currency signs correctly. Hours columns are written as `hh:mm:ss`.

**Formula safety.** A cell that begins with `=`, `+`, `-`, `@`, a tab or a carriage return can run as a formula when opened in Excel or Sheets, so a crafted name or reason could do harm. The export layer neutralises such text by prefixing an apostrophe. Plain numbers (including negatives) and phone-like text (`+260 97 123 4567`) are left alone. The same function protects the exits CSV, the audit export and other downloads.

**Audit trail of the reports themselves.** Exports write `REPORT_EXPORTED`; previews and saved runs write `REPORT_RUN`; the pay reports (`payroll`, `payroll_consolidated`, `leave_liability`, `expenses`) write `REPORT_RUN` every time they are opened. The entry contains the report title, the number of rows and the column keys or filters, but **never the values**. Saving, copying and removing a saved report are logged as `REPORT_SAVED` and `REPORT_REMOVED`.

## Audit reports

The audit log has its own read-only screen and export (`/api/v1/audit`), for HR admins, System admins and Compliance officers. Full detail is on [Audit log](/security/audit-log); the reporting-related parts are:

- Filters by date range, person, area (entity type), record id and action, with cursor paging (up to 100 per page).
- **Secrets are never shown** whatever a module wrote: any field named like a password, secret, token, MFA secret or bank account number is hidden.
- **Pay is redacted for people who may not see it.** For anyone other than Payroll or Compliance, every numeric value in an entry is hidden except harmless counters (rows, days, years, versions and similar). The point is that HR can read the log without being able to work out a salary from it.
- **CSV export in parts.** An export holds up to 5,000 entries. If more entries match, the file ends with a line `NOT COMPLETE: this file holds part N ...`, the response carries `X-Export-More: true` and `X-Export-Part`, and the file name gets a `-part-N` suffix. The user asks for part N+1 or narrows the dates. This is how a partial file announces itself, so nobody mistakes it for the whole log.
- **Integrity check (MongoDB API).** `GET /audit/verify` checks a hash chain: every ten minutes new entries are sealed, each with a hash that includes the previous entry's hash, so a later edit or removal of a sealed entry breaks the chain. Entries are kept 7 years. The check cannot cover entries changed in the few minutes before sealing, nor someone with full database access who rebuilds the whole chain; see [Audit log](/security/audit-log).
- Exporting is itself audited (`AUDIT_LOG_EXPORTED`).

## Limits

- The builder covers **employee data** only. There is no builder for payroll lines, attendance rows or leave requests; those come from the ready-made reports.
- Builder runs and exports stop at 5,000 people, and the CSV does not say so.
- No scheduled or emailed reports: reports are run on demand.
- Charts are a single bar list per report; there are no cross-tab or pivot views.
- The attendance report's "late" count uses the person's shift start plus the shift's grace period (default 15 minutes) and the company's timezone.
- Reports are not a data-integration channel. For systems that need data on a schedule, use the [REST API](/integration/rest-api) or [webhooks](/integration/webhooks).
