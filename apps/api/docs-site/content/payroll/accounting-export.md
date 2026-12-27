---
title: Accounting export
description: How a finished payroll run becomes one balanced journal for any accounting system, the account mapping, the file formats, the signed push and the older GL file.
order: 6
---

**In short.** When a payroll run has both approvals, MarichiHR can turn it into **one balanced accounting journal** posted to the company's own ledger accounts. Any accounting system can take it, as a file (CSV, JSON, XML, or ready-made imports for QuickBooks, Xero and Tally) or by a signed push to an address the company supplies. A journal that does not balance is never produced.

## Why it is "agnostic"

Every company's chart of accounts is different, and so is its accounting software. Rather than build one connector per product, MarichiHR defines **one standard journal** and lets each company decide which of its own accounts each posting goes to. The standard journal can then be shaped into whichever file the accounting system wants. A company that connects QuickBooks Online, Xero, Zoho Books or Sage can also post the journal straight into that system (see "Pushing" below).

The export is for Payroll admins and Compliance officers. It is available once the run has both approvals or is disbursed (`400` before that).

## Account mapping

Each posting goes to exactly one account. A company sets its own code and name for each; anything not set uses the default.

| Posting key | Side | Default code | Holds |
|---|---|---|---|
| `SALARY_EXPENSE` | Debit | 5000 | Gross earnings |
| `EMPLOYER_CONTRIB_EXPENSE` | Debit | 5010 | Employer statutory contributions |
| `REIMBURSEMENT_EXPENSE` | Debit | 5020 | Expense reimbursements paid through payroll |
| `NET_PAYABLE` | Credit | 2100 | Net pay owed to employees (cleared by the bank payment) |
| `TAX_PAYABLE` | Credit | 2110 | PAYE or TDS withheld |
| `DEDUCTIONS_PAYABLE` | Credit | 2120 | Other employee deductions (pension, loans, unions) |
| `EMPLOYER_CONTRIB_PAYABLE` | Credit | 2130 | Employer contributions owed to authorities |

A deduction code can have its own account (`deductionAccounts`, for example the employee NAPSA code to its own payable account); deduction codes without one go to `DEDUCTIONS_PAYABLE`. The journal then carries one line per deduction code with the key `DEDUCTION:<code>`.

**Split by** (`none`, `department` or `entity`) repeats every line for each department or legal entity, and each line's `dimension` carries that name. Use it for cost centres.

Settings are read and written with `GET` and `PUT /api/v1/payroll/accounting/settings`. Changes are audit-logged (the log notes that an address was set, not the secret).

## How the journal is built

For every payslip in the run the amounts are summed in integer cents (so totals never drift), grouped by dimension, and turned into lines:

| Line | Side | Amount |
|---|---|---|
| Gross salaries | Debit | Sum of gross earnings |
| Employer contributions | Debit | Sum of `EMP_CONTRIB` lines |
| Reimbursements | Debit | Sum of `REIMB` lines |
| Net salaries payable | Credit | Sum of net pay |
| PAYE withheld | Credit | Sum of `TAX` lines |
| Each deduction | Credit | Sum of that `DED` code |
| Employer contributions payable | Credit | Sum of `EMP_CONTRIB` lines |

These balance by construction when nothing is rounded: net pay is gross, minus deductions, minus tax, plus reimbursements, and the employer's contribution appears once on each side. The service **checks** the totals; if debits and credits still differ by more than one cent, the request is refused with `409` and no file is produced. Lines with no amount are left out.

When the company rounds pay (see [Payslips and rounding](/payroll/payslips-rounding)), the amounts owed and the amounts paid can differ by a few cents. That difference is not hidden and not an error: it is added as its own line, **"Rounding of net pay"**, on the **salary expense** account (a debit when the company pays a little more than the payslips add up to, a credit when it pays a little less). With a split by department or legal entity, each part gets its own rounding line, so each part balances. A gap bigger than rounding could explain (more than one whole currency unit per payslip) is **not** absorbed: it still stops the export, because it points to a real fault.

The journal reference is `PAYROLL-<yyyy-mm>-<first 8 characters of the run id>` (with `-OFFCYCLE` for off-cycle runs). It is stable for a run, so use it to avoid importing the same journal twice. The journal date is the last day of the pay period.

> **Note:** The rounding line is covered by an automated test for all three rounding modes (net pay only, whole numbers, cents). The older GL file (`gl-export`) gets the same line.

## The standard journal (JSON)

```json
{
  "journalRef": "PAYROLL-2026-10-1a2b3c4d",
  "date": "2026-10-31",
  "periodStart": "2026-10-01",
  "periodEnd": "2026-10-31",
  "currency": "ZMW",
  "company": "Example Company Ltd",
  "splitBy": "department",
  "lines": [
    { "accountKey": "SALARY_EXPENSE", "accountCode": "6100", "accountName": "Staff salaries",
      "description": "Gross salaries 2026-10 · Sales", "debit": 25000.00, "credit": 0, "dimension": "Sales" },
    { "accountKey": "NET_PAYABLE", "accountCode": "2100", "accountName": "Net salaries payable",
      "description": "Net salaries payable 2026-10 · Sales", "debit": 0, "credit": 19800.00, "dimension": "Sales" }
  ],
  "totals": { "debit": 32000.00, "credit": 32000.00 },
  "source": { "system": "MarichiHR", "payrollCycleId": "<company-run-id>", "payslips": 12 }
}
```

Amounts are decimals with two places in the run's currency; dates are `YYYY-MM-DD`.

## File formats

`GET /api/v1/payroll/cycles/:id/journal?format=<name>` returns the journal as a download. Each export is audit-logged.

| Format | What you get | Notes |
|---|---|---|
| `json` (default) | The standard journal above. | The most complete form. |
| `csv` | `Date, Journal Ref, Account Code, Account Name, Description, Debit, Credit, Dimension` | Works with any system that imports CSV. Values are protected against spreadsheet formula injection. |
| `xml` | A `<Journal>` element with one `<Line>` per posting and a `<Totals>` element. | For systems that take XML. |
| `quickbooks` | `Journal No., Journal Date, Account Name, Description, Debits, Credits` | Columns follow Intuit's journal-import help article. The account **name** must match the one in QuickBooks. |
| `xero` | `*Narration, *Date, Description, *AccountCode, *TaxRate, *Amount, TrackingName1, TrackingOption1` | Debits positive, credits negative, tax rate "Tax Exempt", the dimension goes into a "Department" tracking category. **Check the headers against the template Xero offers on its import screen before the first import.** |
| `tally` | A Tally XML import with one Journal voucher. | Debit entries carry a negative amount and the deemed-positive flag. Ledger names must already exist in Tally. **Test on a copy of the company first.** |

> **Note:** QuickBooks columns come from Intuit's documentation. The Xero and Tally layouts are built from their documentation but have not been verified against a live import in those products; the product says so on screen.

## Pushing the journal to an ERP

There are two ways to push, both started with `POST /api/v1/payroll/cycles/:id/journal/push`.

### Signed webhook (any system)

The company sets an HTTPS address and the system sends the journal there:

```
POST <your address>
Content-Type: application/json
X-MarichiHR-Event: payroll.journal
X-MarichiHR-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
Idempotency-Key: <journalRef>

{ "event": "payroll.journal", "journal": { ... the standard journal ... } }
```

- The address must be **HTTPS and resolve to a public address**; addresses that resolve to private or internal ranges, or that contain credentials, are refused when saved and again on every send.
- The **signing secret** (`whsec_...`) is generated when the address is first saved, or when the company asks to rotate it. It is shown **once** in the response; store it then. The receiver recomputes the HMAC with the secret over `<t>.<body>` and compares, and should reject old timestamps.
- `Idempotency-Key` is the journal reference. A retry of the same run sends the same key, so the receiver can ignore a duplicate.
- Any answer outside 2xx (or no answer within 15 seconds) is recorded as `PAYROLL_JOURNAL_PUSH_FAILED` and the caller receives `502`. Success is recorded as `PAYROLL_JOURNAL_PUSHED`.

A receiver in Node can check a delivery like this:

```js
const [t, v1] = header.split(',').map((p) => p.split('=')[1])
const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
const ok = crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected))
```

The same signature scheme is used for all outgoing webhooks; see [Webhooks](/integration/webhooks).

### A connected accounting system

A company can connect **QuickBooks Online, Xero, Zoho Books or Sage Accounting** (the company signs in at the vendor; Xero journals are left as drafts for the accountant). When one is connected and active, the same push posts the journal there instead, refreshing the connection's tokens as needed. The system remembers each run it posted, because posting a payroll twice would count it twice in the books: a second push needs the explicit "post again" choice (`?again=1`). See [External services](/integration/external-services).

### Auto-push on finalising

When a payroll is disbursed, an event handler pushes the journal automatically if the company switched **auto-push** on and has a webhook address set. Event retries resend with the same idempotency key, so a retry cannot double-post. Without auto-push, a Payroll admin pushes by hand. See [Events and jobs](/architecture/events-and-jobs).

## The older GL file

`GET /api/v1/payroll/cycles/:id/gl-export` produces a simpler CSV (`Date, Journal Ref, Account Code, Account Name, Description, Debit, Credit`). It uses the fixed default accounts above: it **ignores the company's mapping and split settings**. It is refused with `409` if it does not balance. It remains for companies that started with it; new setups should use the journal export.

## Limits

- Account **names** matter to QuickBooks and Tally, which match ledgers by name.
- Xero and Tally outputs are unverified against live imports.
- Auto-push needs a webhook address even when an accounting system is connected.
- The export is of a **run**, not of individual payslips. Per-person detail stays in payroll.

Next: [Expenses and incentives](/payroll/expenses-incentives).
