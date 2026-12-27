---
title: Exits and full and final settlement
description: How resignations and terminations are handled, from the notice and four sign-offs to the final pay calculation, the end of the person's access and the hand-over of their team.
order: 12
---

**In short.** The Exits app runs the whole of someone leaving: a resignation or a termination is recorded, four people sign off that company property and duties are handed back, Payroll computes the "full and final" (F&F) settlement, a second Payroll person approves it, and paying it closes the person's records and ends their login. Money is only visible to Payroll admins; HR sees the status.

## Who does what

| Role | Part in an exit |
|---|---|
| Employee | Hands in a resignation, follows their own exit steps (never any pay figures). |
| HR admin | Starts an exit for anyone, accepts or declines a resignation, chooses the sign-off owners, cancels an exit, restores a login, records a recovery note. |
| Sign-off owner (any user) | Signs the one clearance assigned to them. Not necessarily HR. |
| Payroll admin | Computes the settlement, sees amounts, approves (a different person from the one who computed), pays, downloads the settlement PDF. |

Exits is an installable app (`exits`, see [Plans and apps](/architecture/plans-and-apps)); the API is mounted at `/api/v1/exits` behind the module gate, so a company without the app gets 403 `MODULE_DISABLED`. The exit service is shared by both database modes and runs on MongoDB through the compatible data layer (see [Two database modes](/architecture/two-database-modes)). Every query is scoped to the company, and a person who is neither HR/Payroll nor a sign-off owner on a given exit gets a 404 for it.

> **Note:** the handbook says HR computes the settlement. In the code, `compute` is allowed to Payroll admins only, and `approve` and `pay` need the `payroll:disburse` permission, which only Payroll admins hold. The code is the truth.

## The flow

```mermaid
stateDiagram-v2
    [*] --> requested: employee resigns
    [*] --> initiated: HR starts an exit
    requested --> initiated: HR accepts
    requested --> declined: HR declines
    initiated --> computed: all four signed, Payroll computes
    computed --> computed: recompute
    computed --> approved: second Payroll admin approves
    approved --> paid: pay
    initiated --> cancelled: HR cancels
    computed --> cancelled: HR cancels
```

The "open" statuses are `requested`, `initiated`, `computed` and `approved`. A person can have only one open exit at a time.

### 1. Starting an exit

**By HR.** `POST /exits` takes the employee, an exit type, a reason, the notice date and the last working day, plus the owners of the sign-offs. The exit type is one of the company's configurable "exit type" master values (see [Employees](/modules/employees)); each type says whether the employee or the employer ended the contract, which decides how a short notice is treated.

Checks before anything is written:

- The last working day cannot precede the notice date or the hire date.
- If the last day is already in the past the exit is "backdated"; HR must confirm it deliberately (error code `BACKDATED_EXIT` otherwise).
- The employee must not already have an open exit.
- The four sign-off owners must be different people, all active users of the company, and not the person leaving. The MANAGER sign-off defaults to the direct manager; if there is none, HR must name someone.

**By the employee.** `POST /exits/resign` lets any employee hand in a resignation with a reason and an optional proposed last day. If they give none, the system proposes today plus the notice period from their running contract. The exit starts as `requested`, and all HR admins are notified. HR then **accepts** (optionally adjusting dates and choosing the sign-off owners, which turns it into a normal initiated exit) or **declines** with a reason; the employee is told either way. An employee can resign again after a declined or a paid exit.

### 2. Notice period

The notice period comes from the contract in force on the last working day (`noticePeriodDays`). The days served are the days between the notice date and the last day. If served is less than required there is a **shortfall**, handled by one of three actions: `recover` (deduct from the settlement), `buyout` (pay in lieu), `waive`. When HR does not choose, the default follows who ended the contract: recover when the employee ended it, buy out when the employer did.

### 3. The four clearances

Every exit has four sign-offs, one per department label: **IT** (assets and accounts), **FINANCE** (advances and dues), **ADMIN** (ID card, facilities) and **MANAGER** (hand-over). Each is assigned to one user, who is notified with a link. Only that user can sign their clearance (403 for anyone else, including HR), optionally with a note of up to 500 characters. Signing twice is refused. Each signature is audited and published as an event.

The "My sign-offs" list (`GET /exits/clearances/mine`) shows a person the clearances waiting for them. When the last of the four is signed, Payroll admins are told that the settlement is ready to compute.

A sign-off still pending more than 3 days after the exit started gets a reminder to its owner, at most once every 20 hours (done by the daily job below).

### 4. Computing the settlement

Computing is blocked until every clearance is signed. Payroll admins compute it with `POST /exits/:id/compute`, optionally adding up to 20 one-off recoveries (a description and a positive amount each). Recomputing is allowed until the settlement is approved. The result is stored on the exit as lines with totals:

| Section | What it contains |
|---|---|
| salary | The last month's pay, prorated to the last working day by the same payroll engine used for monthly runs (earnings, deductions, tax). |
| reimbursement | Approved expense claims waiting to be paid; paid untaxed. |
| encashment | Unused encashable leave days x daily rate (basic divided by 30). |
| notice | Notice recovery (deduction) or pay in lieu (earning), days short x daily rate, unless waived. |
| recovery | The one-off recoveries entered by the payroll person. |
| gratuity | Gratuity by the person's tax country, from the statutory tables (the lines show the formula used). |

Rules that protect the money:

- A person's **tax country** must be known (their profile, else the company's); otherwise the compute stops with `TAX_COUNTRY_MISSING`.
- If the regular payroll run for the same month already contains this person and is not yet paid, compute stops with `PAYROLL_RUN_OPEN`: the last month must be paid in one place only. If that run is already paid, the salary lines are **not repeated** and a warning says so.
- Every line stores its formula text, so the settlement can be explained line by line. Warnings are kept with the exit. One standing warning notes that leave encashment and notice pay are not taxed in this settlement.

> **Limits:** the per-day rate for encashment and notice is basic / 30 in every case. Tax on terminal benefits is not yet modelled separately.

### 5. Negative settlements

If deductions exceed earnings the net is negative: the employee owes money. The exit cannot be approved or paid until someone records **how it is recovered or that it is waived** (`POST /exits/:id/recovery`, with a note of at least 5 characters, an optional recovered amount, and a waived flag). Without it the API answers 409 `RECOVERY_REQUIRED`. HR sees only that a recovery note is needed; the recovered amount is visible to Payroll admins.

### 6. Approval and payment

Approval is maker-checker: the approver must not be the person who computed it, and cannot be the person who is leaving. Payment (`POST /exits/:id/pay`) only works on an approved settlement and then does everything in one database transaction:

1. Marks the exit paid (and fails with 409 if it was changed meanwhile).
2. Marks the included reimbursement claims as paid; if any was already paid elsewhere the whole payment is refused and the settlement must be recomputed.
3. Adds the encashed days to the person's leave balance record.
4. Closes every live contract through the contract state machine: a running contract expires on the last working day, one not yet running is cancelled.
5. Archives the employee (status terminated, with a reason) and deactivates their user, revoking refresh tokens.

After the transaction the system writes the audit entries and events, and runs the "after pay" steps below. A paid exit is immutable.

## After payment: access and team

```mermaid
flowchart TD
    A[Settlement paid] --> B[Access tokens revoked at once]
    A --> C[Pending leave cancelled]
    A --> D[Direct reports moved to leaver's manager]
    A --> E[HR asked about alumni access]
```

- **Access ends immediately.** The person's sign-in tokens are invalidated on the spot, not when the 15-minute access token expires. The system remembers the revocation moment per user, and every server instance honours it (a one-minute refresh picks up revocations made by another instance). The person then gets 401 `ACCESS_REVOKED`. See [Authentication](/security/authentication).
- **Leave is called off.** Pending and approved leave starting after the last day (all pending leave, when paid) is cancelled and the days go back to the balance.
- **Direct reports are reassigned** to the leaver's own manager, and the audit log records who moved. The new manager and the moved people are notified. If the leaver had no manager, HR is told to give those people one.
- **Alumni.** If the company has the [Alumni portal](/modules/alumni), HR is asked whether to give the person an alumni login. It is never switched on automatically.

## The last-day job

`exit-last-day` runs at 25 minutes past every hour (UTC), per company, so every timezone flips on time; it is idempotent (see [Events and jobs](/architecture/events-and-jobs)). For each open exit (initiated, computed or approved):

- Once the company's today is after the last working day, the person's **login is ended**: the user is deactivated, tokens revoked, an `EXIT_LOGIN_ENDED` audit entry written and HR notified. HR can put the login back (`POST /exits/:id/restore-login`) if the person is working a longer hand-over. Leave requested for days after the last day is called off.
- Sign-offs pending more than 3 days produce the reminders described above.

If HR **cancels** an exit (allowed while initiated or computed, with a reason) the employee's exit date and reason are cleared, and a login that the job had ended comes back.

## Visibility, exports and notifications

- Employees see their own exit through `GET /exits/mine`: steps and who has signed, never amounts.
- `GET /exits` and the CSV `GET /exits/export.csv` are for HR and Payroll; only Payroll sees currency and net payable. The CSV neutralises cells that could run as spreadsheet formulas, see [Reports](/modules/reports).
- The settlement PDF (`GET /exits/:id/settlement.pdf`) is Payroll-only, uses the same PDF engine as payslips and is audited.
- Notification types, all in the "People and records" group: `exit.requested`, `exit.request_decided`, `exit.clearance_assigned`, `exit.initiated`, `exit.clearance_overdue`, `exit.ready_to_compute`, `exit.reports_reassigned`, `exit.login_ended`, `exit.alumni_available`. See [Notifications](/architecture/notifications).
- Domain events `exit.initiated`, `exit.clearance.signed`, `exit.clearance.completed`, `fnf.computed`, `fnf.approved`, `fnf.paid`, `exit.cancelled` and `employee.archived` are published, so [automation rules and webhooks](/integration/automation) can react to them.
- The [Reports](/modules/reports) module has an Attrition report built on the exits.

## Limits

- Exactly four clearances; the departments and their number are fixed.
- One shared per-day divisor (30) for encashment and notice.
- Terminal-benefit tax is not computed separately.
- "Pay" records that the settlement was paid; the Exits app itself does not send money to a bank. I could not find a bank-file export for settlements in the exit code, so the transfer is arranged outside it.
