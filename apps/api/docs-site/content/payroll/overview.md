---
title: Payroll overview
description: The monthly payroll flow step by step, who does each step, the two-person approval rule, the review checks, and what feeds a payslip.
order: 1
---

**In short.** Payroll in MarichiHR is a short, strict sequence: create a run for a pay period, lock attendance, calculate everyone's pay, review the result, have two different Payroll admins approve it, then finalise it. A finalised run can no longer be changed. No single person can both prepare and release money, and HR administrators never see anyone's pay.

## The idea

Payroll is where mistakes cost real money and where fraud is most tempting, so the system is built around three rules.

1. **Calculation is separated from approval.** The run calculates every payslip from rules and data. People then review the outcome instead of typing figures.
2. **Two different people approve.** The first and second approvals must come from different Payroll admins. A large payroll can also need a System admin's sign-off.
3. **Pay stays with payroll.** Salaries, contracts and payslips are visible only to Payroll admins (and Compliance officers, who can read). HR admins run the people side but never see pay. See [Roles and permissions](/security/roles-and-permissions).

Payroll is an installable app (see [Plans and apps](/architecture/plans-and-apps)). Salary structures and statutory tax are part of it. Everything below applies only to companies that have it installed.

## The monthly flow

The status of a run is stored on the run itself (`payroll_cycles`). The visible stored values are `draft`, `processing`, `review`, `approved` and `disbursed`. "First approval" and "second approval" are not separate statuses: both happen while the status is `approved`, and the run records who gave each one.

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Locked : lock attendance
    Locked --> Processing : run payroll
    Processing --> Review : calculation finished
    Processing --> Draft : calculation failed
    Review --> Review : fix data and run again
    Review --> FirstApproved : first approval
    FirstApproved --> SecondApproved : second approval by a different admin
    FirstApproved --> Review : reopen
    SecondApproved --> Review : reopen
    SecondApproved --> Disbursed : disburse
    Disbursed --> [*]
```

"Locked" means the run is still `draft` but has an attendance lock time recorded. "Processing" is a short in-between state while the calculation is running.

| Step | What happens | Who can do it |
|---|---|---|
| 1. Create the run | Pick the period (normally a month). Optionally narrow it to a legal entity or a pay group. | Payroll admin (`payroll:run`) |
| 2. Lock attendance | Every attendance record in the period becomes read-only. This stops a day being changed after pay is calculated. A normal run cannot start without it. | Payroll admin |
| 3. Get ready | A checklist shows what would go wrong before you run (see below). | Payroll staff |
| 4. Run payroll | Pay is calculated for every eligible person. The run moves to `review`. It can be run again as often as needed while in review. | Payroll admin |
| 5. Review | Summary, a "needs a look" list and a month-on-month comparison. | Payroll staff |
| 6. First approval | Moves the run to `approved`. | A user with the `payroll_admin` role |
| 7. Second approval | Must be a **different** Payroll admin. | A different `payroll_admin` |
| 8. Sign-off (only if needed) | A System admin approves a run above the company's amount limit. | System admin, not one of the two approvers |
| 9. Disburse | Run becomes `disbursed`. Payslips are released to employees (unless already released). | Payroll admin (`payroll:disburse`) |
| 10. Files and payment | Bank file, mobile money list, accounting journal and statutory files are produced; someone records that the bank payment was made. | Payroll admin |

### Approval and the two-person rule

The first approval needs the `payroll_admin` role. The second approval is refused if it comes from the same person as the first, with a message telling them to give a second person the role if they are the only Payroll admin. Each approval is a single conditional update on the run (it only succeeds if the status is still what the approver saw), so two people clicking at once cannot both win. Every approval is written to the [audit log](/security/audit-log).

An approval is also refused when any payslip in the run has a negative net pay: those must be fixed and the run calculated again first.

A company can choose **one approval instead of two** (Settings, Payroll). Only a System admin can change it, and only when no run is in progress. When it is "one", the single approval counts as both and the run records that it was a single approval. The default for every company is two.

### Sign-off above a threshold

A System admin can set an amount (`payrollSignoffAbove`). If the run's total net pay is above it, a System admin must sign it off after the Payroll approvals. The sign-off person must be someone other than the two approvers. Disbursing is refused until the sign-off exists. The System admin sees only totals (people, gross and net), never individual pay. Setting the amount to empty switches the rule off. Eligible System admins are notified when a run reaches this point.

### Reopening

Before disbursing, a Payroll admin can **reopen** an approved run. This clears both approvals and any sign-off, puts the run back in `review` and the payslips back to draft. After disbursing, there is no reopen. See "Immutability" below.

## Payroll inputs

A **payroll input** is a one-off item for one person in one run: a bonus, a loan recovery, an advance recovery, an arrear. Input types belong to the company. The defaults created at signup are Manual Bonus, Advance Recovery, Referral Bonus, Salary Arrear, Leave Encashment and Loan Recovery; each is either an earning or a deduction.

Inputs can be added only while the run is `draft` or `review`. An input is **ignored by the calculation until someone approves it**, and the approver must be a different user from the person who added it (unless the company chose single approval). Unapproved inputs show up both in the checklist and in the review as a warning, so they are not forgotten. After approving, run payroll again so the amount is included.

Other modules post inputs for you: [incentives](/payroll/expenses-incentives) become inputs, and salary-revision arrears are posted as a "Salary Arrear" input (see [Payslips and rounding](/payroll/payslips-rounding)).

## What feeds a payroll run

For every active, non-terminated person the run looks at:

| Source | What is used |
|---|---|
| **Contract** | The contract running in the period: monthly wage, annual cost to company, currency, salary structure and the fixed pay parts (see [Salary rules](/payroll/salary-rules)). No contract or no structure means the person is left out, and the run says why. |
| **Employment dates** | Joiners are paid from their start date, leavers up to their last day. |
| **Attendance** | Days marked absent, "lwp" (leave without pay) or half day reduce paid days. A clock-in with no clock-out marked absent automatically is **not** deducted; it produces a warning instead. |
| **Leave** | Approved unpaid leave reduces paid days. Paid leave does not. A leave request that went beyond the balance can be partly unpaid. |
| **Overtime** | Approved overtime requests become an earning (rate defaults to 1.5 times the hourly rate). |
| **Payroll inputs** | Approved inputs for this run. |
| **Expenses** | Finance-approved claims in the contract's currency are added after tax (see [Expenses and incentives](/payroll/expenses-incentives)). |
| **Incentives and revisions** | Posted as inputs; revisions change the next contract version. |
| **Statutory tables** | The rates in force at the end of the period (see [Statutory tax](/payroll/statutory-tax)). |

People who are exiting with a last day on or before the period end are skipped by the monthly run and paid through their **full and final settlement** instead (see [Exits](/modules/exits)).

### Calculation speed and safety

Payslips are calculated several at a time (default 8, set by `PAYROLL_CONCURRENCY`), with a progress counter the screen reads. The run first "claims" the cycle by moving it to `processing`, so two people cannot start it at once. If the calculation fails as a whole, the run returns to `draft`. A failure for one person (for example a broken formula) does not stop the others: that person is listed as skipped with the reason. The list of skipped people and all warnings are stored with the run, so they are still visible after a refresh.

## Pay groups, entities, off-cycle and correction runs

- **Pay groups** are sets of people paid on the same schedule (monthly, bi-weekly or weekly). A run can be created for one group, and only its members are included.
- **Legal entities**: a run can be limited to one legal entity.
- **Overlap rule**: two regular runs for the same people cannot overlap in time. A run "for everyone" overlaps any run; a run for one entity or group overlaps that entity's or group's runs and runs for everyone.
- **Off-cycle runs** pay only the inputs added to them (bonuses, arrears). A reason is required. No salary is calculated and **no tax is computed automatically**: if the payment is taxable, add a tax deduction input. Off-cycle runs skip the attendance lock.
- **Correction runs** are off-cycle runs that point at an already-paid run (`correctsCycleId`). They exist so a mistake in a paid run is fixed by a new, visible run, not by editing the old one.

## Before the run: the "Get ready" checklist

`GET /api/v1/payroll/cycles/:id/precheck` returns a list of items, each either fine, "check", or information. It looks at:

- whether attendance is locked (when the Attendance app is installed);
- people with no current contract, or a contract with no salary structure (they will be left out);
- bank details missing or not yet checked by a second person (they will be left out of the bank file, not out of pay), and the same for mobile money numbers;
- bank details changed since the last finalised payroll, because a changed account is the usual way pay is diverted;
- two people on the same bank account;
- in Zambia, missing NRC or NAPSA numbers for staff, and missing company TPIN, NAPSA and NHIMA numbers;
- tax and contribution rates that nobody has confirmed with the authority yet;
- new joiners and leavers in the period;
- pending leave requests that overlap the period (unpaid leave changes pay);
- extra items that are not approved yet.

The payment-related items are explained in [Payment methods and files](/payroll/payment-methods-files).

## After the run: review

`GET /api/v1/payroll/cycles/:id/review` groups what needs attention and marks each group as **stop**, **check** or **info**:

| Group | Meaning |
|---|---|
| Pay below zero (stop) | Would take money from the person. Must be fixed. |
| Left out of this run | No contract, no structure, not employed in the period, or was paid last month and missing now. |
| Pay changed by more than N% | Net pay differs from last month's run by more than the company's limit (default 10%, configurable 1 to 100). The review explains the biggest line changes in words. |
| Nothing to pay | A payslip with no earnings. |
| No bank details or not checked | Paid, but excluded from the bank file. |
| Unusually high tax | Tax above 45% of gross. |
| Other notes | One group per kind of warning from the calculation, so the same note on 200 people is a single line. |
| Information | Unpaid leave, new people, people with manual items, leavers. |

The variance report compares each person to the previous run by period. An approver can record that they looked at the open items; that acknowledgement is written to the audit log with what was open at the time. A paged, searchable people list (20 per page, filter by "needs a look" or "held") is also available.

## After finalising

Disbursing, in one database transaction, marks the run and all payslips `disbursed` and marks the expense claims paid in this run as `paid`. If any of those claims was already paid in another run, disbursal is refused. It then releases payslips (if they were not released earlier), settles pending attendance adjustments, and records a `payroll.cycle.disbursed` event. That event notifies Payroll and System admins, posts a "payroll paid" news item for regular runs, and can push the accounting journal (see [Accounting export](/payroll/accounting-export) and [Events and jobs](/architecture/events-and-jobs)).

A company setting ("block finalising", off by default) refuses to finalise while anyone would be missing from the bank file.

After the money has moved at the bank, a Payroll admin can record "paid at the bank" with a date (not in the future), an optional note and an optional amount. The system compares the amount with the run's total net pay and says whether it matches. This is a record only; MarichiHR does not move money.

### Immutability

Once a run is `disbursed`, the code paths that change a run all require an earlier status: running payroll needs `draft` or `review`, adding inputs needs `draft` or `review`, reopening needs `approved`, and tax overrides need `review`. A disbursed run therefore cannot be recalculated, and the only supported way to fix it is a **correction run**. The statutory table versions used by a paid run are also protected: a company's own table version that a paid run used cannot be edited or deleted (see [Statutory tax](/payroll/statutory-tax)).

One value can still change after finalising: a single payslip can be **held** or released again (with a reason), which controls whether the employee can see it. See [Payslips and rounding](/payroll/payslips-rounding).

> **Note:** The status value `locked` is accepted wherever `disbursed` is (exports, statutory files), but nothing in the current code sets it. In practice runs end at `disbursed`.

## Roles at a glance

| Role | Payroll powers |
|---|---|
| Payroll admin | Create, lock, run, reopen, approve (first or second), disburse, inputs, bank and mobile money files, salary structures and revisions. |
| Compliance officer | Read payroll data, company tax-table versions, sign off tax overrides, statutory files. Cannot run or approve. |
| System admin | Sign-off above the threshold (totals only), changes the approval mode and the threshold. Does not see individual pay. |
| HR admin | None. Can read the payroll settings screen (no pay in it) and change the payslip layout. Cannot open runs, payslips or contracts. |
| Employee | Own released payslips only. |

## Limits

- The run reads leave, attendance and overtime straight from their records, so payroll accuracy depends on those being decided before the run.
- Off-cycle payments have no automatic tax.
- The approval, sign-off and amount rules are enforced by the API, not only by the screen.
- Currency: a person is paid only in their contract currency. A claim in a different currency is not paid and is reported as a warning. A bank file or mobile money list cannot mix currencies.

Next: [Salary rules](/payroll/salary-rules).
