---
title: Statutory tax and contributions
description: Where tax and social-security rates live, how Zambia, India, Kenya and Nigeria are calculated, declarations, certificates, filing, DigiTax, overrides, and which rates are not yet confirmed.
order: 3
---

**In short.** Tax and pension rates are not written into formulas. They live in **statutory tables**: dated, sourced records that every payslip reads. Each table says where its figures came from and whether anyone has confirmed them with the authority. When a rate changes, a new dated version is added; old runs keep the version they used. MarichiHR calculates tax and prepares the files, but it does not itself file returns with a tax authority.

## Statutory tables

A statutory table is one row per **code and start date**. A row holds:

| Field | Meaning |
|---|---|
| `country`, `code`, `name` | For example `ZM`, `ZM_PAYE`, "Zambia PAYE (monthly)". |
| `effectiveFrom` | The first day the figures apply. |
| `params` | The numbers: bands, rates, ceilings. |
| `sourceUrl`, `sourceNote` | Where the figures come from, in words. |
| `verified` | `true` only when the figures come from the authority's own published text, or the owner confirmed them. `false` means taken from a secondary source and still to be confirmed. |
| `tenantId` | Empty for the shared rows; set for a company's own version. |

For a payroll period, the engine takes, for each code, the newest row whose start date is on or before the **end of the period**. A company's own version wins over the shared one with the same date. The shared tables are reference data copied into the production database by a script; they are the same for every company. The rows are cached in memory for ten minutes per server process, so a freshly entered company version can take up to ten minutes to reach other running instances.

Every payslip line that came from a table stores a short reference ("ZM_PAYE 2026-01-01") in `statutoryRef`. That is the audit trail from a figure on a payslip back to the rate and its source.

### Company versions

A **Compliance officer** can enter the company's own version of a table (`POST /api/v1/tax/tables`) when, for example, the law changes before MarichiHR's shared row does. The new figures must have exactly the same shape as the shared table (same keys, numbers where numbers were, rates as fractions such as `0.3` for 30%), so formulas that read them keep working. Rules that protect history:

- A version that a paid run already used cannot be edited. Enter the change with a later "in force from" date instead.
- A version that any run has used cannot be deleted.
- Saving or removing a version is written to the audit log with the old and new figures.

## What is calculated for each country

> **Important:** The rates below are those in the shared tables at the time of writing. Several are marked **not yet confirmed**. The "Get ready" checklist of every run lists unconfirmed rates in plain words so the payroll admin and accountant can check them before paying. See "Honest notes" at the end.

### Zambia

| Item | Basis | Rate in the table | Status |
|---|---|---|---|
| **PAYE** (`ZM_PAYE`, from 2026-01-01) | Gross emoluments, monthly, not cumulative | First K5,100 at 0%; to K7,100 at 20%; to K9,200 at 30%; above at 37% | Confirmed: taken from ZRA's published 2026 example. |
| **NAPSA** (`ZM_NAPSA`) | Gross earnings up to a monthly ceiling | 5% employee and 5% employer. Ceiling K34,164 (2025). Ceiling K37,236 from 2026-01-01. | The 2025 row is confirmed from NAPSA's notice. The **2026 ceiling is not confirmed**: it comes from a software vendor's statutory update and was not found on NAPSA's site. |
| **NHIMA** (`ZM_NHIMA`) | Basic salary | 1% employee and 1% employer | Confirmed from the National Health Insurance Act and NHIMA guidance; the table notes a possible future increase. |
| **Contractor withholding** (`ZM_WHT_CONTRACTOR`) | The fee | 15% | **Not confirmed**: confirm rate and exemptions with ZRA. |
| **Gratuity** (`ZM_GRATUITY`) | Basic pay earned in a long-term contract | 25%, for contracts of 12 months or more | Confirmed by the company owner. Whether permanent contracts qualify is contested; the system pays nothing for a permanent contract and warns. |

PAYE is charged on **gross emoluments**; pension is not deducted first. NAPSA applies the ceiling before the 5%. NHIMA reads basic pay only.

### India

India uses the **new tax regime** (section 115BAC) with the **cumulative method**: each month the engine projects the year's income as pay so far plus this month's gross for the months left, applies the standard deduction, the slabs, the rebate (with marginal relief just above its limit) and 4% cess, subtracts tax already deducted, and spreads the rest over the months left. Financial year starts in April.

| Item | Figures | Status |
|---|---|---|
| `IN_TDS_NEW` | Slabs 0% to 4 lakh, then 5, 10, 15, 20, 25, 30%; standard deduction 75,000; rebate up to 60,000 when taxable income is at most 12 lakh; cess 4% | Confirmed from the Income Tax Department and the Union Budget summaries. |
| Surcharge | Income above 50 lakh | **Not computed.** The payslip gets a warning to check TDS by hand. |
| EPF | 12% of basic, capped at 1,800 | Written into the starter formula, not a table. |
| Professional tax | Fixed 200 (Maharashtra) | A fixed rule: change it for your state. |
| `IN_TDS_194J` (contractors) | 10% on professional fees | **Not confirmed.** The 30,000-a-year threshold in the table is not tracked: the rate applies to each payment. |
| `IN_GRATUITY` | 15 days per completed year, monthly wage ÷ 26, minimum 5 years, ceiling 20 lakh | Confirmed by the company owner. |
| `IN_MIN_WAGE` | National floor wage and the rule that basic should be at least 50% of pay | **Not confirmed**; state minimum wages are higher. |

Verified **tax declarations** lower the projection (see below), but only items the new regime allows; under the new regime that is employer NPS (section 80CCD(2)).

### Kenya

All Kenya rows are **not yet confirmed** with the authorities; the figures agree across several published calculators.

- PAYE: monthly bands at 10%, 25%, 30%, 32.5% and 35% (up to 24,000, then to 32,333, to 500,000, to 800,000, above), less personal relief of 2,400 a month. PAYE is worked out on pay **after** NSSF, SHIF and the housing levy.
- NSSF: 6% each side up to an upper limit of 108,000 from February 2026.
- SHIF: 2.75% of gross, at least 300, no cap.
- Affordable Housing Levy: 1.5% each side.
- Minimum wage (general, cities): 15,201.65.

### Nigeria

Also **not yet confirmed**.

- PAYE under the Nigeria Tax Act 2025: annual bands, 0% up to 800,000, then 15, 18, 21, 23 and 25%, applied to annualised pay less pension. Anyone at or below the national minimum wage (70,000 a month) pays none. Rent relief is **not applied**.
- Pension: 8% employee and 10% employer, on basic, housing and transport.

### Minimum wage and basic share

When a contract is created, the wage is checked against the country's `*_MIN_WAGE` table if one exists. A contract below the minimum is refused, except for contractors and interns. The shared tables defined in the repository have no Zambian minimum-wage row, so there is no automatic check for Zambia unless such a table is added. The India "basic at least 50%" figure produces a warning on the payslip, not a refusal.

## Contractors and withholding

A contractor is paid a fee with tax withheld at a flat rate: no PAYE, no pension. The Zambia contractor starter uses `zm_withholding` (15%); the India one uses `in_tds_194j` (10%). The withholding line is a `TAX` line, so it appears in the totals and statutory returns like other tax. See [Salary rules](/payroll/salary-rules).

## Manual tax overrides, with sign-off

Sometimes a figure has to be corrected by hand (a back-dated exemption, a tax directive). The override is deliberately slow:

1. A **Payroll admin** asks for an override on one tax line of one payslip, with a reason of 10 to 300 characters. The run must be in `review`.
2. A **Compliance officer other than the requester** approves or rejects. If the run has moved past review, approval is refused until Payroll reopens it.
3. On approval, the line's amount is replaced, total deductions and net pay move by the difference, and the line is marked `override` with a note citing the sign-off.
4. If the run is calculated again, every override already signed off is re-applied.

Requests, decisions and amounts (old and new) are in the audit log, and the Compliance officers are notified.

## Tax declarations and certificates

**Declarations.** Each person can declare what they plan to invest or claim for a year (sections: employer NPS 80CCD(2), 80C, 80CCD(1B), 80D, HRA, 24(b), other), attach proof documents, and submit. A Payroll admin, never the person themselves, accepts each line, possibly for a lower amount, or returns the declaration with a note. Payroll opens a proof only through the declaration that cites it, using a 60-second link that is audit-logged. Only **verified** declarations affect tax, only for sections the regime allows, and each section is capped. Payroll can set a **window** (opens and closes dates); submissions outside it are refused, and people are reminded when it opens and three days before it closes.

**Statements and certificates.** `GET /api/v1/tax/statement` gives a month-by-month summary of pay, tax and contributions for a calendar year (or April to March for India), read from **finalised** runs only. `GET /api/v1/tax/certificate` produces the annual certificate as a PDF, including verified declarations. After a year has ended, a Payroll admin can release that year's certificates once, which notifies everyone who was paid in it. Each issue is audit-logged. People can read only their own; Payroll staff can read anyone's.

## Statutory returns and files

For each finalised run, the **Tax and filings** screen shows the returns the run owes: which payslip line codes belong to each authority, the amount, and whether it was filed.

| Authority | Return | Lines carried |
|---|---|---|
| ZRA (Zambia) | PAYE | `PAYE_ZM`, `WHT_ZM` |
| NAPSA | Pension | `NAPSA_EMP`, `NAPSA_EMPLOYER` |
| NHIMA | Health insurance | `NHIMA_EMP`, `NHIMA_EMPLOYER` |
| KRA (Kenya) | PAYE and housing levy | `PAYE_KE`, `AHL_*` |
| NSSF (Kenya), SHIF | Pension, health | `NSSF_*`, `SHIF` |
| NRS (Nigeria), PenCom | PAYE, pension | `PAYE_NG`, `PENSION_*` |
| Income Tax Department (India) | TDS on salary | `TDS` |
| EPFO (India) | Provident fund | `EPF_*` |

**Every adapter except India TDS is a "manual" adapter**: the return is filed on the authority's own portal, and a person records the authority's reference number in MarichiHR. A filing cannot be recorded complete without a reference. In `sandbox` mode (the default, `FILING_MODE`) a submit returns a sample reference so screens can be tried; in `live` mode a manual adapter refuses and tells the user to file on the portal. The India TDS adapter (WhiteBooks) is a **placeholder**: it can send a packaged return in live mode if its keys are set, but no documented endpoints exist for it yet, so treat it as not built.

**Authority files.** For Zambia, Kenya and Nigeria, MarichiHR also builds the upload file each portal takes, from the run's payslips (national ID numbers are decrypted only to put them into the file): NAPSA and NHIMA contribution schedules, a ZRA PAYE schedule, KRA's simplified PAYE return sheet, and a generic Nigeria PAYE schedule. Each builder lists plain-words problems first ("3 people have no NRC number") and carries a note when its layout is **not confirmed against the authority's current template**. At the time of writing none of the five is marked verified: ZRA and the Nigerian state services publish no upload template, and NAPSA's, NHIMA's and KRA's layouts are partly from guides and third-party descriptions. Downloads are audit-logged. Only Payroll and Compliance staff can use them.

**Due dates.** A daily job reminds Payroll and Compliance staff of unfiled returns: three days before, on the day, and weekly once late. Zambia and Nigeria are due on the 10th of the next month, Kenya's KRA return on the 9th.

## DigiTax and ZRA Smart Invoice

DigiTax is a service that connects businesses to Zambia's ZRA Smart Invoice system. MarichiHR's integration with it is **only for Smart Invoice purchases made from expense claims** (see [Expenses and incentives](/payroll/expenses-incentives)).

**What it is not:** DigiTax's published API has no PAYE, payroll or return endpoint. MarichiHR therefore does **not** file PAYE, NAPSA or NHIMA through DigiTax, and nothing in this product claims to.

Safety rules in the code: one DigiTax key belongs to one company and one TPIN, named by the host's `DIGITAX_TENANT` setting, so no other company sees or uses it. A key that is not a test key is refused unless `DIGITAX_LIVE=true` is explicitly set.

## Honest notes: what is not yet confirmed

1. **Zambia NAPSA 2026 ceiling (K37,236)** comes from a vendor notice, not NAPSA. Until confirmed, high earners' NAPSA could differ.
2. **All Kenya and Nigeria tables**, the Zambia and India contractor withholding rates and the minimum-wage tables are marked unconfirmed.
3. **India**: no surcharge; contractor threshold not tracked; professional tax is a flat 200.
4. **Nigeria**: rent relief is not applied.
5. **No authority upload file is verified** against an official template.
6. **Leave encashment and notice pay in a final settlement are not taxed** (a warning says so).
7. **Filing**: no return is submitted to an authority automatically.

The checklist before every run states the unconfirmed rates in use; ask your accountant to confirm them, and enter a company version if they differ.

Next: [Payslips and rounding](/payroll/payslips-rounding).
