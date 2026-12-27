---
title: Salary structures and rules
description: How pay is described as an ordered list of rules, the formula language, the variables and functions it can use, country starters, grade bands and a worked Zambian example.
order: 2
---

**In short.** Nobody types a payslip. Each company describes pay once, as a **salary structure**: an ordered list of **rules** such as "Basic is 60% of the wage", "NAPSA is 5% of gross" and "PAYE comes from the tax table". Each contract points at a structure. At run time the payroll engine walks the rules in order for every person and produces the payslip lines.

## Building blocks

| Concept | Meaning |
|---|---|
| **Structure type** | A grouping such as "Monthly Employee" (wage type monthly or hourly). |
| **Salary structure** | A named list of rules, optionally tied to a country. Contracts link to one. Structures are per company. |
| **Salary rule** | One line of pay: a code, a name, a category, an amount method, an optional condition, a sequence number and whether it shows on the payslip. |
| **Rule category** | Decides how the rule's amount is counted. Categories are shared reference data. |
| **Contract** | The person's pay terms (wage, annual cost, currency, structure, grade band, optional fixed parts). |
| **Grade band** | A salary range (minimum, middle, maximum, currency) a contract can be linked to, for pay policy. |

Rules and the structure live together: on MongoDB a structure document embeds its rules, so a structure is always read and changed as a whole. Removing a rule marks it inactive rather than deleting it, so history stays understandable.

## Rule categories

The engine keeps a running total for each category. Rules read those totals to build on each other.

| Category | Purpose | Counted toward |
|---|---|---|
| `BASIC` | Basic salary | Gross (with ALW) |
| `ALW` | Allowances such as housing and transport; also overtime and earning inputs | Gross |
| `GROSS` | Gross salary, a total line | Gross figure of the payslip |
| `DED` | Deductions from the employee: employee pension, health insurance, loan recovery | Total deductions |
| `TAX` | Income tax (PAYE, TDS) and withholding tax | Total deductions |
| `EMP_CONTRIB` | What the employer pays on top (employer pension, levy). Not deducted from the person. | Shown, never deducted |
| `NET` | Net pay, a total line | Net pay |
| `REIMB` | Reimbursements. Added by the engine after tax, never by a rule. | Added to net only |

If a structure has no `GROSS` rule the engine computes gross as `BASIC + ALW` and warns. If it has no `BASIC` rule it warns too. If a `NET` rule exists and differs from "gross minus deductions" by more than one cent, the run warns. A negative net pay is flagged and blocks approval.

Employer contributions never reach the employee: the API removes `EMP_CONTRIB` lines from any payslip an employee reads, and the payslip layout can hide them from the printed version.

## Rule types

Every rule has an `amountType`:

| Type | How the amount is worked out |
|---|---|
| `fixed` | A fixed number. For `BASIC` and `ALW` rules the fixed amount is multiplied by the **part-month factor** (see below), so a joiner is paid proportionally. Fixed amounts in other categories are not scaled. |
| `percentage` | A percentage of a **base**. The base is the code of an earlier rule, or a category code such as `GROSS`. The engine looks first in earlier rules, then in category totals. |
| `python_code` | A formula (the name is historical: it is not Python). See the next section. |

The `percentage` base must be a category code or an earlier rule's code. A rule is validated when it is saved.

### Order matters

Rules run in ascending `sequence`. A rule can only read what has already been calculated. That is why the starter structures put `BASIC` and allowances first, then `GROSS`, then deductions, then `TAX`, then employer contributions, then `NET`. Saving a rule that reads `rules.X` where X runs later is refused, with a message telling you to give it a higher sequence. Removing, renaming or moving a rule that another rule uses is also refused, naming the rules that depend on it.

## The formula language

Formulas are evaluated by a sandboxed copy of the open-source **math.js** expression parser. They are never run as JavaScript or Python.

- One expression, up to 500 characters. No `;`, no new lines.
- An optional `result =` prefix is accepted and ignored: `result = contract.wageMonthly * 0.6` and `contract.wageMonthly * 0.6` are the same.
- The functions that could change the evaluator or run other code (`import`, `createUnit`, `evaluate`, `parse`, `simplify`, `derivative`, `reviver`) are switched off.
- The answer must be a finite number, otherwise the rule fails and that person is skipped with the reason.
- The usual math.js functions work: `min`, `max`, `round`, `floor`, `ceil`, `abs`, `sqrt`, comparisons, `and`, `or`, and `condition ? a : b`.

### Variables a formula can read

| Name | Contents |
|---|---|
| `contract.wageMonthly` | Monthly wage, **already prorated** for unpaid days and part months. |
| `contract.fullWageMonthly` | The full, unprorated monthly wage. |
| `contract.ctcAnnual` | Annual cost to company. |
| `contract.variablePayPercent` | The variable pay share on the contract. |
| `contract.comp.CODE` | A fixed pay part on the contract (see below). |
| `categories.BASIC`, `.ALW`, `.GROSS`, `.DED`, `.TAX`, `.EMP_CONTRIB`, `.NET` | Running category totals so far. |
| `rules.CODE` | The amount an earlier rule produced. |
| `inputs.CODE` | The total of approved payroll inputs of that type for this person in this run (0 if none). |
| `payslip.paidDays`, `.lwpDays`, `.workingDays`, `.factor` | Worked-day facts. |

Overtime and approved payroll inputs are added to the category totals **before** any rule runs. So a `GROSS` rule of `categories.BASIC + categories.ALW` automatically includes a bonus, and a `DED` input is already inside `categories.DED` when the tax rule runs.

### Statutory functions

These read the statutory tables in force at the end of the pay period (see [Statutory tax](/payroll/statutory-tax)). If a table is missing for that date, the rule fails with "No <table> table is in force on <date>".

| Function | Country | What it returns |
|---|---|---|
| `compute_zra_paye(x)` | Zambia | Monthly PAYE on gross emoluments, by bands. |
| `napsa_employee(gross)`, `napsa_employer(gross)` | Zambia | 5% each side, capped at the monthly ceiling. |
| `nhima_employee(basic)`, `nhima_employer(basic)` | Zambia | 1% each side of basic. |
| `zm_withholding(fee)` | Zambia | Flat withholding on a contractor fee. |
| `compute_india_tds(gross, ded)` | India | Cumulative monthly TDS, new regime. |
| `in_tds_194j(fee)` | India | Flat TDS on a professional fee. |
| `ke_nssf_employee/employer(gross)`, `ke_shif(gross)`, `ke_ahl_employee/employer(gross)`, `compute_ke_paye(taxable)` | Kenya | NSSF, SHIF, housing levy and PAYE after personal relief. |
| `ng_pension_employee/employer(base)`, `compute_ng_paye(gross, pension)` | Nigeria | Pension and PAYE. |

Each payslip line that used a statutory table records which version it came from (the table code and its "in force from" date), so any figure can be traced to the rate that produced it.

## Conditions

A rule can run only sometimes. Set `conditionSelect` to `python_expression` and give a `conditionExpr`, written in the same language and with the same variables. If it is false the rule is skipped and produces no line. For example, a rule with condition `contract.comp.NO_NAPSA == 0` is skipped for people flagged as exempt.

## Contract components: `contract.comp.CODE`

Some companies pay each person fixed amounts that do not follow a percentage of one wage: basic 4,000, transport 500, lunch 300, other 200. A contract can therefore carry **components**: a map of code to amount. Codes are upper case (letters, digits and `_`, up to 25 characters); amounts are non-negative numbers.

A rule reads a component as `contract.comp.TRANSPORT`. When a person is paid for part of a month, every component is multiplied by the part-month factor, exactly like a prorated wage. Components that begin with `NO_` are treated as flags (for example `NO_NAPSA`): a flag of 0 stays 0 after scaling, so conditions on it keep working. Customers use this to reproduce their own payroll workbooks to the cent.

When a structure reads components, the contract form asks for exactly those. The rule editor's dry run (below) supplies sample values for any component a rule mentions.

## Part-month factor

For each person the engine counts the working days in the pay period (using their working calendar, Monday to Friday by default) and the working days they were actually employed. Unpaid leave and absences are subtracted:

```
paidDays = working days in the employment window - unpaid days
factor   = min(1, paidDays / working days in the whole period)
```

A half-day absence counts as 0.5. The prorated wage is `fullWage × factor` and is what `contract.wageMonthly` returns; `contract.fullWageMonthly` keeps the original. So "Basic = 60% of `contract.wageMonthly`" automatically shrinks for a joiner or someone on unpaid leave.

## Trying a rule: the dry run

`POST /api/v1/salary/rules/check` runs the **whole structure**, with the candidate rule added (or swapped in when editing), through the real payroll engine on a sample wage (default 10,000). It returns the amount the rule produced, gross, net and every line. It also checks that the code is unique, that percentage bases and `rules.X` references exist and run earlier, and that conditions are not empty. The same check runs when a rule is saved, so an invalid rule cannot be stored.

## Country starters

`GET /api/v1/salary/structures/starter` previews, and `POST` creates, a ready-made structure for the company's country, so a new company can pay people before writing a formula. Each is a normal structure that can be edited afterwards. Creating a second one with the same code is refused.

| Country | Structure | Pay split | Statutory rules |
|---|---|---|---|
| Zambia | Zambia Standard Monthly | Basic 60%, housing 25%, transport 15% of the wage | NAPSA, NHIMA, PAYE; employer NAPSA and NHIMA |
| India | India Standard Monthly | Basic 50%, HRA 50% of basic, special allowance the rest | EPF 12% (capped at 1,800), professional tax fixed 200 (Maharashtra rate: change it), TDS; employer EPF |
| Kenya | Kenya Standard Monthly | Basic 70%, house allowance 30% | NSSF, SHIF, housing levy, PAYE after relief; employer NSSF and levy |
| Nigeria | Nigeria Standard Monthly | Basic 50%, housing 30%, transport 20% | Pension 8% (employer 10%), PAYE |
| Any other | Standard Monthly | Basic 60%, allowance 40% | None: add your own |

Contractors have separate starters for Zambia (withholding on the fee) and India (TDS under section 194J), with no pension or health contributions. The rates behind all of this are explained, with their sources and confirmation status, in [Statutory tax](/payroll/statutory-tax).

## Grade bands

A grade band has a code, name, minimum, middle and maximum salary and a currency, and must satisfy minimum ≤ middle ≤ maximum. Contracts can be linked to a band together with their structure (`POST /api/v1/salary/contracts/:contractId/link-structure`). A band cannot be switched off while live contracts use it. Bands are a reference for pay policy; the payroll calculation itself does not read them.

## A worked example: Zambia, K10,000

Take the Zambia starter with a monthly wage of K10,000, a full month, no unpaid days and no inputs. The numbers below are the ones the code's own self-checks assert.

| Step | Rule | Working | Amount |
|---|---|---|---|
| 1 | `BASIC` | 10,000 × 0.60 | 6,000.00 |
| 2 | `HOUSING` | 10,000 × 0.25 | 2,500.00 |
| 3 | `TRANSPORT` | 10,000 × 0.15 | 1,500.00 |
| 4 | `GROSS` | basic + allowances | 10,000.00 |
| 5 | `NAPSA_EMP` | 5% of gross (under the K37,236 ceiling) | 500.00 |
| 6 | `NHIMA_EMP` | 1% of basic | 60.00 |
| 7 | `PAYE_ZM` | see below | 1,326.00 |
| 8 | `NAPSA_EMPLOYER` | 5% of gross (employer, not deducted) | 500.00 |
| 9 | `NHIMA_EMPLOYER` | 1% of basic (employer, not deducted) | 60.00 |
| 10 | `NET` | 10,000 − 560 − 1,326 | **8,114.00** |

PAYE on K10,000 uses the 2026 bands in the statutory table: the first K5,100 at 0%, K5,100 to K7,100 at 20% (K400), K7,100 to K9,200 at 30% (K630), above K9,200 at 37% (800 × 0.37 = K296). Total K1,326. Pension is not deducted before PAYE, which follows the authority's rule.

For K20,000 the same structure gives NAPSA 1,000, NHIMA 120, PAYE 400 + 630 + 3,996 = 5,026, and a net of **13,854.00**. The code's check asserts both results (8,114 and 13,854).

> **Note:** These figures show how the engine behaves. They were checked against the code's self-checks, not yet against a real payslip from a customer's former system. The NAPSA ceiling used for 2026 is not yet confirmed by NAPSA; see [Statutory tax](/payroll/statutory-tax).

## Flexi baskets

A structure can have a **flexi pot**: one rule (named by `potCode`) whose amount the employee may split across a list of allowed components, each with its own maximum (for example fuel, phone, learning). Payroll configures the pot and components; the employee chooses an amount per component; a Payroll admin approves or returns the choice (not their own). The approval notifies the employee and applies from the next run.

At run time, an approved choice replaces the pot line with one line per component. If the choices add up to more than the pot, they are scaled down to fit. Any remainder stays on the pot line, labelled "unallocated". The total pay is unchanged: the basket only changes how the same amount is labelled. Components therefore show on the payslip as `FLEXI_<CODE>` lines.

## Who can change what

Salary structures, rules, grade bands, input types and contract linking need the Payroll admin's `salary:write` permission. Reading them needs payroll staff access. HR admins cannot open any of it. Every change is audit-logged.

## Limits

- Formulas are single expressions. Complicated logic is built by chaining rules, not by writing programs.
- Components apply per contract; revisions on pay made of components require every component to be restated (see [Payslips and rounding](/payroll/payslips-rounding)).
- Overtime uses one rate multiplier per approved request (1.5 by default) on an hourly rate of full wage ÷ (working days × 8).

Next: [Statutory tax](/payroll/statutory-tax).
