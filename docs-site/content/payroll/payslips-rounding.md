---
title: Payslips, rounding and pay changes
description: What a payslip contains, how the PDF is made, release and hold, the three rounding modes, salary revisions with arrears, pay review, final settlements and how money is stored.
order: 4
---

**In short.** A payslip is created by the payroll run and stored with all its lines inside one document. Employees can open their own payslip only after payroll releases it. The company chooses how amounts are rounded. Changes to pay after the fact go through a two-person process (salary revisions, with arrears) rather than by editing old payslips.

## What a payslip holds

One payslip belongs to one person in one run. It stores:

| Part | Contents |
|---|---|
| Totals | Gross earnings, total deductions, net pay, currency, status (`draft`, `approved`, `disbursed`). |
| Days | Working days in the period, paid days, unpaid leave days. |
| **Lines** | One entry per element of pay: code, name, **category**, sequence, amount, how it was computed (`fixed`, `percentage`, a formula, `payroll_input`, `overtime`, `flexi`, `override`, `reimbursement`), the formula used, a link to the source record (a payroll input, an overtime request, an expense claim) and the statutory table version used. |
| **Worked days** | Four rows: work days, paid leave, unpaid leave (`lwp`) and overtime hours. |
| Hold | Whether the payslip is withheld, and the reason. |

On MongoDB the lines and worked-day rows are **embedded** in the payslip document, so a payslip is always read and replaced as one unit and a line can never be orphaned. The line categories are the ones in [Salary rules](/payroll/salary-rules). Reimbursements are added after tax as `REIMB` lines, so they never change gross or tax.

There is no year-to-date column on the payslip. Year totals are in the annual tax statement (see [Statutory tax](/payroll/statutory-tax)).

### Who can see which payslip

| Reader | Sees |
|---|---|
| Employee | Only their own payslip, and only once it is **released** and **not held**. A payslip that is not theirs or not yet released answers "not found", the same as one that does not exist. Employer-contribution lines are removed from what they receive. |
| Payroll admin, Compliance officer | Any payslip in the company, at any stage. |
| HR admin, manager, System admin | None. Payslips are pay, and pay belongs to Payroll. |

Employees list their payslips at `GET /api/v1/payroll/payslips/me`. Every PDF download is audit-logged.

## Payslip PDF

`GET /api/v1/payroll/payslips/:id/pdf` produces an A4 PDF. The server builds an HTML page and prints it with a **headless Chrome browser** (Puppeteer). One shared browser instance is kept running and each PDF uses a short-lived page in it. While rendering, the page is blocked from making any network request except for embedded `data:` content, so a payslip cannot be used to reach other servers. All text is HTML-escaped.

If Chrome cannot start on the host, the API answers `503` with the first line of the cause ("the PDF engine could not start on the server") instead of a vague error. The API's Docker image installs a system Chromium for this reason, and hosts that build from source download Chrome during the build; see [Deployment](/operations/deployment).

The PDF shows the company name, logo and contact details (address, P.O. Box, phones, email, website, set in the company profile), the person, the pay period, the day counts, earnings, deductions, tax, reimbursements, employer contributions (muted, labelled as not deducted), gross, deductions, net pay, a footer and the status.

### The company's payslip layout

HR, Payroll or System admins can change the layout in Settings (`/api/v1/payroll/payslip-template`): the title word, an accent colour, a header note, a footer note, and whether to show the logo, the employer contributions and the day counts. Anything missing or odd falls back to the standard layout. A **preview** is drawn with invented figures, so someone who is not allowed to see pay can design the layout without seeing a real payslip.

## Release and hold

Releasing a payslip is the moment employees can see it. A Payroll admin can release as soon as the run is approved, or leave it: **disbursing releases automatically** if it has not been done. Release notifies each employee that their payslip is ready and records a `payslip.released` event for each. A run is released only once.

A single payslip can be **held** (`POST /payroll/payslips/:id/withhold`) with a required reason, and un-held later. A held payslip is hidden from the employee even if the run was released. Holding does not change the money in the run; it controls visibility (for example while a query is resolved). Both actions are audit-logged.

## Rounding

Each company chooses one of three modes (Settings, Company; stored on the company as `payrollRounding`). It applies **the next time payroll is run**; a run already done keeps its figures.

| Mode | Setting | What is rounded |
|---|---|---|
| With cents | `none` (default) | Every amount is rounded to 2 decimals as it is calculated. Nothing else. |
| Whole numbers for every line | `whole` | Every amount on the payslip is rounded to a **whole currency unit**: earnings, deductions, tax and net. Halves round up. |
| Net pay only | `net` | Lines keep their cents; **only the net pay** is rounded to a whole number. This matches most spreadsheets. |

### Example

A person on a monthly wage of 9,876.00 with the Zambia starter structure:

| Line | With cents | Whole numbers | Net pay only |
|---|---|---|---|
| Basic (60%) | 5,925.60 | 5,926 | 5,925.60 |
| Housing (25%) | 2,469.00 | 2,469 | 2,469.00 |
| Transport (15%) | 1,481.40 | 1,481 | 1,481.40 |
| Gross | 9,876.00 | 9,876 | 9,876.00 |
| NAPSA (5% of gross) | 493.80 | 494 | 493.80 |
| NHIMA (1% of basic) | 59.26 | 59 | 59.26 |
| PAYE | 1,280.12 | 1,280 | 1,280.12 |
| **Net pay** | **8,042.82** | **8,043** | **8,043** |

In "whole numbers" mode each rule reads the already-rounded totals before it (the 1% of basic is worked out on 5,926), so small differences can build up along the chain. In "net only" mode the lines are exact and the single rounding at the end is easy to explain. Reimbursements are included in the net before it is rounded.

> **Important:** Two things to know before choosing "net pay only". On the payslip, net pay can differ from "gross minus deductions" by up to half a unit (that is the point of the mode). And the accounting journal and the older GL file are refused if debits and credits differ by more than one cent, so a run whose net pay was rounded on its own can in principle fail that check. This combination is not covered by an automated test; if you use that mode and export a journal, check the first export (see [Accounting export](/payroll/accounting-export)).

## Salary revisions and arrears

A raise is not made by editing a contract. A **salary revision** is raised by one Payroll admin and approved by another.

1. **Raise.** Choose the person, the new annual cost, new monthly wage, an optional new structure, an effective date that is the **first day of a month**, and a reason. The revision builds on the latest running or already-agreed contract and must start after it began. Twelve months of wage cannot exceed the annual cost. A person with a revision already waiting cannot have a second. Nobody can revise their own pay.
2. **Pay made of components.** If the contract is made of fixed parts (basic, transport, lunch), the new amount of **every** part must be given (zero for none), so nothing drops out by accident and the raise really changes what is paid. The wage alone would not.
3. **Big raises.** If the wage rises by more than the company's limit (default 25%; a System admin can change it, 0 switches it off), a **System admin must sign it off first**, someone other than the person who raised it.
4. **Approve.** A different Payroll admin approves. Approval, in one transaction, ends the current contract the day before the effective date and creates the next contract version (running if the date has come, "confirmed" if it is in the future), keeping the structure, grade band, currency and notice period, with the fixed parts carried over. The person is told their pay is changing.
5. **Arrears.** If the effective date is in a month that has already been paid, the system works out the difference. For each finalised monthly run from that date on the **old** terms, it takes the regular pay actually paid (basic and allowances from rules, not bonuses or overtime) and multiplies it by new terms divided by old terms, minus one. Because it uses what was really paid, a month with unpaid days gives proportionally smaller arrears. A month already paid on the new contract adds nothing.
6. **Post.** A Payroll admin posts the arrears into an open run (`draft` or `review`) as a "Salary Arrear" input, which then needs its own approval by a different person, like any input. The amount is worked out again at that moment, so a month paid after the approval is included. If a revision lowered pay, the arrears are negative and the system tells you to recover the difference with a deduction input instead.

## Pay review (compensation review)

A **review cycle** is the company-wide version of the same idea. Payroll opens a cycle with an effective date (the 1st of a month) and a budget as a percentage of each manager's team's annual cost. Managers then recommend an increase percentage for each of their direct reports. The design protects pay privacy: managers see percentages and totals, never a person's pay, and **totals are hidden for teams of fewer than three people** so an aggregate cannot reveal one salary. Payroll approves or rejects each recommendation (not their own pay), and approving past a manager's budget needs a written reason. Applying a review turns approved recommendations into salary revisions, each still waiting for a second Payroll admin. The review is described again with incentives in [Expenses and incentives](/payroll/expenses-incentives).

## Final settlement lines

When someone leaves, their last month and everything owed is calculated as a **full and final settlement** by the [Exits](/modules/exits) module, using the same payroll engine. Only after every clearance sign-off is done can it be computed. It shows lines in sections:

| Section | Line |
|---|---|
| Salary | Last month's earnings, deductions and tax, prorated to the last working day. If a regular run for that month was already paid, salary is **not repeated**; if it is still open, the settlement is refused until that run is finished or the person is removed from it. |
| Reimbursements | Approved expense claims. |
| Encashment | Encashable leave balance in days × basic ÷ 30. |
| Notice | Pay in lieu of notice (employer ended it early), recovery of a short notice (employee ended it), or waived. |
| Recovery | Amounts the employee owes, entered by payroll. |
| Gratuity | By statutory rule for the person's tax country (see [Statutory tax](/payroll/statutory-tax)). |

Net payable is earnings minus deductions. Only Payroll admins see the amounts. Leave encashment and notice pay are **not taxed** in the settlement, and a warning says so.

## Negative net pay

Net pay can fall below zero (for example a large loan recovery). The system treats this as a stop:

- the engine adds a warning and the review shows it as "Pay below zero";
- **the run cannot be approved** until the payslips are fixed and the run calculated again;
- a person with zero or negative net pay is left out of the bank file and the mobile money list, with the reason;
- a negative **settlement** cannot go to payment until a person records how it will be recovered, or that it is waived.

## How money is stored

Money amounts are **decimal numbers rounded to two decimals at every step** of the calculation (or to whole units in whole-number mode). In the relational code layout they are `NUMERIC` columns; on MongoDB, the production database, they are stored as plain numbers (double precision) and the API rounds them to cents. Where many amounts are added together (bank file totals, the journal, the payment-summary check), the sums are made in **integer cents** and divided at the end, to avoid floating-point drift. Currencies are three-letter codes and every amount carries its own. See [Data model](/architecture/data-model).

## Limits

- A disbursed run is not edited; fix it with a correction run or a revision with arrears.
- The payslip has no year-to-date columns.
- Salary revisions apply from the first day of a month only.

Next: [Payment methods and files](/payroll/payment-methods-files).
