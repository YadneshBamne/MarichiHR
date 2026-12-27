---
title: Expenses, incentives and pay reviews
description: Expense claims and pre-approvals, how reimbursements are paid untaxed through payroll, ZRA Smart Invoice purchases, incentive schemes and budgets, kudos points and compensation reviews.
order: 7
---

**In short.** Money that is not salary also flows through payroll. Staff **expense claims** are approved in two steps and then paid, untaxed, on the next payslip. **Incentives** (spot awards, commissions, performance bonuses) are nominated, approved by HR and turned into payroll inputs. Both reuse the same checks as the rest of payroll: someone other than the requester approves, and amounts are only paid once.

Expenses is an installable app; incentives and compensation reviews belong to the payroll area. See [Plans and apps](/architecture/plans-and-apps).

## Expense claims

### Setting up

The company configures what can be claimed (Expenses, Configuration):

| Setting | Meaning |
|---|---|
| **Categories** | Name and code, an optional **maximum per claim** (with "enforce": refuse above it, or just flag the claim as over limit), an optional **receipt number required above** an amount, and active or inactive. New companies start with Travel, Meals (150, enforced), Accommodation, Communication and Other. |
| **Per-diem rates** | Daily allowance by country (and optionally city), with currency and an in-force period. A city rate beats the country rate. |
| **Exchange rates** | Rates from a foreign currency to the company's home currency, each effective from a date. |
| **Claim age limit** | How old an expense may be when claimed. Default 90 days; 0 means no limit; Payroll, HR or System admins can set up to 730. |

The home currency is the company's base currency. A claim in another currency uses the newest exchange rate effective on the **expense date**. If there is no such rate the claim is refused with a clear message; nothing is guessed.

### Making a claim

A claim is either:

- **Actual**: a category, an expense date, description, currency, amount and an optional receipt number; or
- **Per diem**: a country (and city), a number of days and a date. The amount is days × the rate in force.

Every amount is stored three ways: in the currency spent, the exchange rate used, and in home currency. The system refuses:

- a date in the future, or older than the age limit;
- a receipt number missing where the category demands one;
- an amount above an *enforced* category limit (a non-enforced limit only marks the claim "over limit" for the approver);
- a duplicate. The same receipt number cannot appear on two live claims in the company, and the same person cannot repeat an identical claim (same date, category, amount, description). Rejected and withdrawn claims do not count.

The claimant is always the person signed in; it is never taken from the request. Receipts (photos or PDFs, 5 MB each, up to 5 per claim) can be attached while the claim is still waiting, and opened by the claimant, their manager and Finance/HR through short-lived links. When the claim is made the person is told straight away if something would stop them being **paid**: no running contract, a contract in a different currency, or missing or unchecked bank details.

### Approval

```mermaid
stateDiagram-v2
    [*] --> Submitted
    Submitted --> ManagerApproved : manager approves
    Submitted --> Rejected : manager rejects
    Submitted --> Withdrawn : claimant withdraws
    ManagerApproved --> FinanceApproved : finance approves
    ManagerApproved --> Rejected : finance rejects
    FinanceApproved --> Paid : payroll disbursed
    Paid --> [*]
```

1. **Manager.** The person's direct manager (or an HR admin) approves or rejects. Nobody approves their own claim (the only exception, an HR admin with no manager, is recorded as a self-approval in the audit log).
2. **Finance.** A user with the finance permission (Payroll admins; HR admins also hold it) approves or rejects. It must be a **different user from the manager approver**, and never the claimant.

Rejections need a reason and notify the claimant. Approvals notify the claimant that it will be paid with the next payroll. All steps are audit-logged, and the manager and finance steps also appear in the [Approvals inbox](/modules/dashboard-and-approvals).

### Pre-approval

Before spending, a person can ask for **money, travel or accommodation** (what for, why in at least ten characters, how much, destination and dates). It goes up the reporting line (manager, then their manager, then HR) or through an approval chain HR has set up for "pre_approval". Once approved, Finance sees it, the person submits their bills as claims **against it**, and Finance closes it when it is settled. The request shows how much has been claimed so far.

### Paid through payroll, untaxed

A finance-approved claim waits for the next **regular** payroll run. In that run the engine adds a `REIMB` line for each claim **after tax** only: gross, tax and statutory deductions are unaffected, and the reimbursement is added to net pay. Rules:

- The claim's home currency must equal the person's contract currency. If not, it is **not paid** and the run warns.
- A claim already paid in another run is never paid twice. Disbursing re-checks this inside the same transaction that marks the claims `paid`.
- Off-cycle runs pay only their inputs, so they do not pick up claims.
- Finance sees a list of approved claims still waiting for payroll, with the reason when one cannot be paid.
- A person who is leaving has their claims paid in the final settlement.

On the payslip these appear under "Reimbursements (not taxed)". In accounting they debit the reimbursement expense account. See [Accounting export](/payroll/accounting-export).

### ZRA Smart Invoice purchases (DigiTax)

Some Zambian companies must record their purchases with the tax authority's Smart Invoice system. For **finance-approved or paid receipt claims in kwacha**, Finance can record the purchase through DigiTax:

1. Each expense category is mapped to an item already registered in DigiTax. Only items the authority has **accepted** can be mapped (DigiTax refuses purchases against others).
2. Finance opens a claim, enters the supplier's 10-digit TPIN, the supplier's name and the supplier's Smart Invoice number from the receipt, and sends it. One purchase line is sent with the claim's amount.
3. DigiTax queues it for the authority. The record shows `PENDING`, then `COMPLETED` or `FAILED`; "check status" refreshes it. An error from DigiTax is shown and kept; a failed purchase can be sent again, a pending or completed one cannot.

Per-diem allowances are never sent (they are not purchases). This is for the one company that the host has connected to DigiTax with its own key; other companies see nothing. It records purchases only. See [Statutory tax](/payroll/statutory-tax) for what DigiTax is not.

## Incentives

An **incentive** is a one-off award paid through payroll. The company defines **types** such as Spot award, Referral bonus, Performance bonus and Festival bonus (created the first time anyone opens the screen), each with an optional default amount, a cap, and the payroll earning it is paid as.

### The life of an award

```mermaid
stateDiagram-v2
    [*] --> Nominated
    Nominated --> Approved : HR approves
    Nominated --> Rejected : HR rejects
    Nominated --> Cancelled
    Approved --> Cancelled
    Approved --> Posted : payroll posts to a run
    Posted --> [*]
```

- **Nominate.** HR admins can nominate anyone but themselves; managers can nominate people in their own reporting line. The type's cap applies. A manager's **budget** also applies (below).
- **Approve or reject.** HR admins decide, never on their own nomination or their own award. A rejection needs a reason. Approval re-checks that the type is still on, still within its cap, and the person is still employed.
- **Post.** A Payroll admin posts approved awards into a run that is still `draft` or `review`. Each becomes one **payroll input**, which payroll then approves like any other input, by someone other than the person who posted it (see [Payroll overview](/payroll/overview)). People with no running contract or in a different currency are skipped with the reason. If a posted award's input is later removed, the award returns to "approved" so it is never lost.
- **Visibility.** Employees see their own approved and posted awards; managers see what they nominated and their team's; HR and Payroll see all.

### Manager budgets

HR gives a manager an amount for a period (periods for one manager cannot overlap). A nomination is **refused if it would take the manager over budget**, and a second check after saving catches two nominations made at the same moment. The manager and HR are alerted once at 80% and once at 100%.

### Schemes (commission, KPI bonus, milestone)

A **scheme** is a formula over values entered per person: for example `sales * 0.02` with values "sales". It is written in the same sandboxed formula language as salary rules (see [Salary rules](/payroll/salary-rules)) and tested on sample values before saving. Running a scheme for a period and a list of people either shows the amounts (**dry run**) or creates nominations, each carrying its working ("why this amount"), capped at the type maximum. Nothing earned, or the person running it, is skipped. HR then approves the nominations normally.

### Ratings to variable pay

A Payroll admin (because it reads contracts) can turn review results into suggested variable pay. For a performance cycle, each person's goal scores are averaged and converted to a rating; the company's payout table says what percentage of variable pay that rating earns (default: exceeds expectations 120%, meets 100%, partly meets 50%, below 0%). Suggested pay is annual cost × variable-pay percent × the cycle's months ÷ 12 × payout percent. Nominations created this way show HR only the rating and percentage, **not the amount**, so HR can approve without being able to work back to a salary.

### Kudos points

Recognition posts (kudos) can earn points (default 10 each). To prevent farming: a giver can earn a particular person points only once in 30 days, and a person earns points for at most five kudos a month. Points expire (default after 12 months, oldest first); redemption needs a minimum (default 100) and creates an incentive worth points × point value (default 1) that **HR approves**. Rejecting or cancelling a redemption gives the points back. A 90-day leaderboard is shown. Two redemptions at the same instant cannot spend the same points.

## Compensation (pay) review

Salary changes in bulk follow the same two-person pattern as single revisions. Payroll opens a **review cycle** with an effective date and a budget percentage; managers recommend increases for their direct reports; Payroll approves each (with a written reason to exceed a team's budget) and **applies** them as salary revisions, which a second Payroll admin approves. Managers never see a person's pay, and team totals are hidden for teams under three people. The full mechanism, including arrears, is in [Payslips and rounding](/payroll/payslips-rounding).

## Limits

- Expense claims are paid only in the contract currency and only in regular runs.
- Smart Invoice records purchases only, for one configured company, and is not a payroll filing.
- Incentives cannot be posted to a run that is approved or disbursed; pick a run still open.
- Kudos points and incentives depend on the Workplace and Performance modules being used (see [Workplace](/modules/workplace) and [Performance](/modules/performance)).

Back to [Payroll overview](/payroll/overview).
