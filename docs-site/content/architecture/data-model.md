---
title: Data model
description: How MarichiHR stores data in MongoDB, covering collections, ids, company scoping, embedded records, money, dates, indexes and history.
order: 5
---

**In short.** Production data lives in MongoDB Atlas, in one database shared by all companies. Each record carries the id of the company it belongs to, and every query filters on it. Collections keep the names of the original SQL tables, ids are UUID strings, records that always travel together (a payslip and its lines, a user and their roles) are stored inside one document, and money is stored as plain numbers that the API rounds to cents.

## One database, many companies

All companies share the same collections. The separation is **logical**: a field called `tenantId` (the company's id; "tenant" is the technical word for one customer company) is on every company-owned record, and the code filters on it in every query. [Multi-tenancy](/architecture/multi-tenancy) explains how that is enforced and tested. This page is about the shape of the data itself.

Shared reference data, such as the salary-rule categories and the statutory tax tables (PAYE bands, NAPSA and NHIMA rates), have no company id: they are global, each row cites its source, and a company can layer its own version or an approved override on top (see [Statutory tax](/payroll/statutory-tax)).

## Conventions

### Collection names and ids

Collections keep the **names of the original tables** (`employees`, `leave_requests`, `payroll_cycles`, `payslips`), so the API responses and the older code did not have to change. The id of every record is a **UUID string** stored as `_id`. When a record is returned as JSON, `_id` becomes `id` and Mongoose's version counter is dropped. Both `createdAt` and `updatedAt` are maintained automatically on the core collections.

Why UUID strings instead of MongoDB's own ObjectId? Because the same ids were already in use on the PostgreSQL flavour, in links, webhooks and exports. Keeping them avoids any translation.

### Embedded children

Where a child record is always read and replaced together with its parent, it is **embedded** instead of living in its own collection:

| Parent | Embedded inside it | Why |
|---|---|---|
| `users` | `userRoles` (role id, role *name*, validity dates, scope) | A person's roles are needed on every sign-in; no join. The role **name** is stored next to the id because the access token carries role names. |
| `payslips` | `lines` (each earning, deduction and tax line) and `workedDays` | A payslip is calculated, shown and frozen as one unit. |
| `employee_contracts` | `stateTransitions` (each change of contract state) and `components` (per-person fixed amounts that salary rules read) | The contract's history travels with it. |
| salary structures | The salary rules | The rules of a structure are edited and evaluated together. |
| resource calendars | Their working days | Read as one weekly pattern. |

A consequence worth knowing: because lines are embedded in the payslip document, a payslip cannot be half-written. It is replaced as a whole or not at all.

### Money

Amounts are stored as ordinary numbers (`Number`) in the document, not as strings or decimals. The API **rounds every amount to cents** when it reads or writes, and the payroll engine rounds each line as it is produced. A company can also choose to round every payslip amount to a whole currency unit, or to round only the net pay; see [Payslips and rounding](/payroll/payslips-rounding). One setting (`payrollSignoffAbove`, the net-pay threshold for the third sign-off) uses MongoDB's exact decimal type.

> **Note:** Money columns were exact `NUMERIC` values in PostgreSQL. In MongoDB they are numbers rounded at the edges. Money is stored per currency: every payslip, contract and claim carries its own currency code, and nothing silently converts one currency into another.

### Dates

Two kinds of date are kept apart on purpose:

- **Instants**, such as when a record was created or when someone clocked in, are stored as full timestamps (UTC).
- **Date-only values**, such as a birthday, a hire date, a leave day or a pay period start, are stored as **midnight UTC of the calendar date**, built from a `YYYY-MM-DD` string with shared helpers (`businessDate.ts`). They are never built or compared with local-time functions, so a server in any time zone cannot shift a leave day by one day. A company's own time zone is stored on the company and used only when working out "today" for that company.

### Sensitive fields

Bank account numbers, mobile-money numbers, authenticator secrets, single-sign-on client secrets and stored face readings are **encrypted individually** with AES-256-GCM before they are saved (field-level encryption using `BANK_ENCRYPTION_KEY`). The API returns only the last four digits of a bank number, and a response filter removes the raw key as a second safety net. Passwords are stored only as bcrypt hashes. See [Data protection](/security/data-protection).

### Archive, do not delete

Records are switched off with an `active` flag (and for people an archive date, who archived and why), not removed. People can be reinstated. Payslips of a disbursed payroll run are immutable. Deleting data for good happens only in defined cases such as a privacy erasure request or the retention rules for closed grievances and old audit entries.

## Indexes, unique keys and consistency

Indexes are declared in code and **created at start-up** (the server calls `syncMongoIndexes()` and `ensureEnabledModels()` before it listens). There are no hand-run migrations on MongoDB.

Unique indexes carry business rules, so races cannot create duplicates:

| Collection | Unique key | What it prevents |
|---|---|---|
| `tenants` | `slug` | Two companies with the same workspace address |
| `users` | `tenantId + email` | The same email twice in one company |
| `employees` | `tenantId + employeeCode`, and `userId` | A repeated employee code; one login for two employees |
| `payslips` | `payrollCycleId + employeeId` | Two payslips for one person in one run |
| `helpdesk_tickets` | `tenantId + number` | Duplicate ticket numbers |
| `ts_weeks` | `tenantId + employeeId + weekStart` | Two timesheets for the same week |
| `refresh_tokens` | `token`, with an expiry index | Reuse; expired tokens disappear on their own |
| `device_punches` | device, device user and time | A terminal resending the same punch twice |

Other consistency tools:

- **Atomic updates.** State changes use conditional updates such as "set approved only where status is still review". If two people click at once, one of them wins and the other gets a clear conflict, not a double action.
- **Transactions.** Operations that must succeed together (sign-up, which creates the company, roles, calendars and first administrator, and the compatible client's `$transaction`) use MongoDB multi-document transactions, which Atlas supports.
- **Idempotent handlers.** Event handlers can run twice safely.
- **Idempotency keys.** Pushes to accounting systems carry an `Idempotency-Key`.

## The main collections, by area

The list below groups the collections a reader is most likely to meet. It is not every collection; the complete list of tables and columns is in the database diagram (see the end of this page).

| Area | Collections |
|---|---|
| Company and access | `tenants`, `roles`, `users`, `refresh_tokens`, `org_units`, `job_positions`, `work_locations`, `legal_entities`, `pay_groups`, `master_values` |
| People | `employees`, `employee_contracts`, `employee_position_history`, `employee_documents`, addresses, identities, education, family, emergency contacts, previous employment, skills, `custom_field_definitions`, `profile_requests` |
| Leave | `leave_types`, `leave_balances`, `leave_allocations`, `leave_requests`, `leave_approvals`, `leave_blackouts`, `leave_year_end_runs` |
| Attendance | `attendance_records`, `attendance_regularisations`, `attendance_adjustments`, `attendance_policies`, `overtime_requests`, `shift_templates`, `employee_shifts`, `roster_days`, `holiday_calendars`, `holidays`, `resource_calendars` |
| Approvals and tasks | `approval_chains`, `approval_steps`, `approval_delegations`, `activities`, `activity_types`, `chatter_messages` |
| Payroll | `salary_structure_types`, `salary_structures`, `salary_rule_categories`, `grade_bands`, `payroll_cycles`, `payslips`, `payroll_inputs`, `payroll_input_types`, `salary_revisions`, `comp_review_cycles`, `statutory_tables`, `tax_declarations`, `tax_filings`, `tax_overrides`, `bank_file_formats`, `accounting_settings` |
| Expenses and incentives | `expense_categories`, `reimbursement_claims`, `expense_requests`, `per_diem_rates`, `fx_rates`, `incentives`, `incentive_schemes`, `incentive_budgets` |
| Recruitment, performance, exits | `job_openings`, `candidates`, `interviews`, `performance_cycles`, `performance_goals`, `employee_exits`, `exit_clearances` |
| Workplace | `announcements`, `policies`, `policy_versions`, `policy_acceptances`, `grievances`, forum collections (`forum_spaces`, `forum_threads`, and others), `kudos` |
| Integration and platform | `webhooks`, `webhook_deliveries`, `automation_rules`, `automation_runs`, `api_keys`, `domain_events`, `notifications`, `audit_logs`, `saved_reports` |

## Collections that exist only on MongoDB

Some modules were built after the move and have no PostgreSQL tables:

| Module | Collections |
|---|---|
| Helpdesk | `helpdesk_categories`, `helpdesk_tickets`, `counters` (ticket numbers) |
| Timesheets | `ts_projects`, `ts_weeks` |
| Confirmation | `confirmation_cases`, `confirmation_templates` |
| Alumni | `alumni_access`, `alumni_letters` |
| Advanced performance | `appraisal_competencies`, `appraisal_cycles`, `appraisals`, `appraisal_peer_feedback`, `improvement_plans`, `performance_goal_meta` |
| Face and location check-in | `geomark_settings`, `geomark_enrolments`, `geomark_checks` |
| Biometric terminals | `biometric_devices`, `device_users`, `device_punches` |
| Recruitment extras | `careers_settings`, `careers_openings`, `recruitment_templates` |
| Platform | `dashboard_layouts`, `password_resets` (with an expiry index), `company_connections`, `journal_pushes`, `optional_holiday_picks`, `attendance_lock_periods`, `grievance_meta`, `assistant_feedback` |
| Operations | `job_runs` (the scheduler's timetable), `audit_chain` (the audit hash-chain heads), `sandbox_baseline` |

Backups are not stored in the live collections. The nightly encrypted backup is written to a **separate database in the same Atlas cluster** (its collections include `files` and `runs`), so a bad write to the live data cannot touch yesterday's copy. See [Backups](/operations/backups).

## History and audit

History is kept in several complementary ways:

- **`audit_logs`**: who did what, to which record, with the old and new values. Entries are sealed into a hash chain by a scheduled job ([Audit log](/security/audit-log)).
- **State transitions** embedded in a contract.
- **`employee_position_history`**: department, manager and job changes, including future-dated ones that are applied by a nightly job.
- **`policy_versions`**: each published version of a policy, with acceptances recorded against the version.
- **`salary_revisions`**, **`leave_year_end_runs`** and payroll cycles: dated records of changes that affect pay.
- **`domain_events`**: every event recorded, delivered ones kept for 30 days.

## How this relates to the 137-model Prisma schema

The original design is the Prisma schema in `packages/database/prisma/schema.prisma`: 137 models. It remains the single description of fields, relations and defaults: the Prisma-compatible client on MongoDB reads it to know a model's columns, relations and unique keys ([Two database modes](/architecture/two-database-modes)). The hand-written Mongoose models in `infrastructure/mongo/mongo.ts` are used for the core collections where the shape changed (embedded roles and payslip lines) and for MongoDB-only modules. Relations that were joins in PostgreSQL are references by id in MongoDB, resolved in code.

## The core entities

```mermaid
erDiagram
  TENANT ||--o{ USER : has
  TENANT ||--o{ EMPLOYEE : employs
  USER ||--o| EMPLOYEE : "signs in as"
  EMPLOYEE ||--o{ CONTRACT : holds
  EMPLOYEE ||--o{ LEAVE_REQUEST : submits
  TENANT ||--o{ PAYROLL_CYCLE : runs
  PAYROLL_CYCLE ||--o{ PAYSLIP : produces
  EMPLOYEE ||--o{ PAYSLIP : receives
  CONTRACT ||--o{ PAYSLIP : "priced by"
```

A few of the key fields:

| Entity | Notable fields |
|---|---|
| Tenant | `slug`, `name`, `baseCurrency`, `timezone`, `modules` (installed apps), `plan`, `addons`, `onboardedAt` |
| User | `tenantId`, `email`, `passwordHash`, `mfaEnabled`, `userRoles[]`, `mustChangePassword`, `hrScopeUnitIds` |
| Employee | `tenantId`, `userId`, `employeeCode`, `orgUnitId`, `managerId`, `employmentStatus`, `hireDate`, encrypted bank fields |
| Contract | `employeeId`, `wageMonthly`, `ctcAnnual`, `currency`, `salaryStructureId`, `status`, dates, `components` |
| LeaveRequest | `employeeId`, `leaveTypeId`, `startDate`, `endDate`, `totalDays`, `status` |
| PayrollCycle | period dates, `status` (draft to disbursed), approver ids, `legalEntityId`, `payGroupId` |
| Payslip | `payrollCycleId`, `employeeId`, gross, deductions, net, `currency`, embedded `lines[]` |

## The database diagram

A complete diagram of every table and column is available as a PDF: [the database diagram](/downloads/MarichiHR-Database-Diagram.pdf) (also on the [Downloads](/downloads) page). It groups the 137 tables into 11 area diagrams, lists the newer collections that exist only on the MongoDB version, and ends with an appendix of every column. The diagram describes the Prisma schema, which is also the structure the MongoDB collections mirror.

## Limits

- **No per-company export button.** Backups cover the whole database; the restore tool can bring back all of it or one company, but a self-service export of a whole company's data is not built ([Limitations](/reference/limitations)).
- **Logical, not physical, isolation.** Companies share collections; isolation depends on the code and its tests, not on separate databases.
