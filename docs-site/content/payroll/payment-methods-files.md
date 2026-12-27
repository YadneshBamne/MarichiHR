---
title: Payment methods and payment files
description: How people are paid (bank, mobile money, cash), how payment details are protected and checked by a second person, and the bank file and mobile money list payroll produces.
order: 5
---

**In short.** MarichiHR works out what each person is owed and produces the files a company needs to pay them. It does not move money. Each person is paid by **bank**, **mobile money** or **cash**. Payment details are encrypted, only their last four digits are ever shown, and a second person must check every new or changed detail before it can appear in a payment file.

## Three ways to be paid

Each employee has a payment method. Bank is the default.

| Method | Details held | What payroll produces |
|---|---|---|
| **Bank** | Bank name (from the company's bank list), account number, branch or SWIFT/BIC code | A **bank file** in the layout the company's bank accepts |
| **Mobile money** | Network (MTN MoMo, Airtel Money, Zamtel Kwacha or other) and the wallet number | A **mobile money list** (CSV) |
| **Cash** | Nothing | Counted and totalled in the payment preview. No file. |

The calculation of pay does not depend on the method; only the payment file does. A person with no payment details is **still paid in the run** (so their payslip exists), but is left out of the file until details are added and checked. The run warns about it, and the checklist lists those people.

## Protecting bank details

A fraudster who can change someone's account number can redirect their salary, so bank details get the strictest handling in the product.

- **Encrypted at rest.** The account number is encrypted with AES-256-GCM using a key held only in the server's settings (`BANK_ENCRYPTION_KEY`). The key must never change for existing data and must be backed up. See [Data protection](/security/data-protection).
- **Never returned.** The API returns only `bankAccountLast4`. Account numbers do not appear in audit logs, in the bank file preview, or in error messages. Decrypting happens only when a payment file is being built.
- **Entered by one person, checked by another.** Entering or changing details (`PATCH /employees/:id/bank`, needs permission to write employee records, which HR admins and System admins have) always resets the "checked" flag. A Payroll admin (`POST /employees/:id/bank/verify`) must then check them. The system compares against the last person who wrote the details and refuses the same person (403), so whoever entered the details can never be the one who checks them.
- **Evidence.** The checker records what they checked the details against (for example a bank letter) and a note. A Payroll admin can also attach **proof files** (JPEG, PNG, WebP or PDF, up to 5 MB each, up to 3 per account). A proof belongs to the account number on file at that moment: when the account changes, the old proof stops showing. Only Payroll admins and Compliance officers can open proofs, through a short-lived signed link.
- **Bulk check.** "Check all" verifies every unchecked detail in one action but, by the same rule, skips any the checker entered themselves.
- **Visibility.** HR admins, Payroll admins and System admins see the bank name, last four digits and whether the details are checked. The checking evidence is visible only to Payroll and Compliance. Employees see their own details in the same masked form.
- **Archived people** cannot have details changed until reinstated.

## Mobile money

Mobile money follows the same pattern as bank details.

- Set with `PATCH /employees/:id/payment` (method, network, number). The number is cleaned (spaces, brackets, `+` and `-` removed) and must be **9 to 13 digits**, for example `0971234567` or `260971234567`.
- It is stored **encrypted**, with only its last four digits kept for display.
- A new or changed number is **not checked**. A Payroll admin who did not enter it, and who is not the person themself, checks it (`POST /employees/:id/payment/verify`), optionally recording what it was checked against. The audit log records who checked it and against what. A bulk version exists and skips numbers the checker entered.
- **Change notices.** When anyone other than the person changes how they are paid, the person and the Payroll admins (except whoever made the change) are notified: "If this is not expected, tell HR or Payroll."
- A payment summary (`GET /employees/payment/summary`) shows how many people use each method and how many still need details or a check.

## What the checklist watches

Before a run, the "Get ready" checklist (see [Payroll overview](/payroll/overview)) reports:

| Item | Meaning |
|---|---|
| Bank details are in | People paid by bank with no bank name or account. People paid by mobile money or cash are never listed here. |
| Bank details are checked | Details a second person has not yet checked. |
| Mobile money numbers are in / checked | The same two tests for mobile money. |
| Bank details changed since the last payroll | Any `BANK_DETAILS_UPDATED` since the last finalised run: "a changed account is the usual way pay is stolen". |
| Two people on one bank account | Same bank and account number. Fine for a couple, worth a look otherwise. (The account numbers are compared in decrypted form but never shown.) |

## Who is included in a file

When a file is requested, each payslip is placed in exactly one group:

| Group | Rule |
|---|---|
| Cash | Counted and totalled if net pay is above zero. Never in a file. |
| Mobile money | Needs network and number, **checked**, net pay above zero, and a number that can be decrypted. |
| Bank | Needs bank name and account, **checked**, net pay above zero, and an account that can be decrypted. |
| Excluded | Anyone failing a rule above, with the reason in words: "no bank details", "bank details not verified", "net pay is zero or negative", "mobile money details not checked", and so on. |

Files are only available once the run has **both approvals** (or is disbursed). If anyone is excluded, the request is refused with a `409` that names each person and reason, unless the caller passes `allowPartial=true`. A company setting can also stop the run being finalised while anyone is excluded (Settings, Payroll). A file cannot mix currencies (`409`). The preview (`GET /payroll/cycles/:id/bank-file/preview`) shows the same grouping with masked numbers and totals, so nobody has to generate a file to see the picture.

Each file generated is audit-logged with the number of people, the total and a SHA-256 hash of the file, so a file can later be proven to be the one that was produced. The audit entry never contains an account number.

## Bank file layouts

Every bank wants a slightly different file. Instead of hard-coding banks, a company configures a **layout** (`bank_file_formats`), and `GET /payroll/cycles/:id/bank-file?formatId=<id>&paymentDate=YYYY-MM-DD` renders the run through it. Without a `formatId`, a generic CSV is produced. Only Payroll admins manage layouts.

### Layout kinds

| Kind | What it produces |
|---|---|
| **Delimited** | CSV, semicolon, pipe and so on. Header row optional. Values are quoted when they contain the delimiter. Layouts with their own preamble lines have the delimiter removed from values instead, because such upload files are read line by line. |
| **Fixed width** | One column after another with set widths, alignment and padding characters. Text is converted to plain ASCII, as banks expect. Each column needs a width. |
| **ISO 20022 pain.001** | The standard XML credit-transfer message (pain.001.001.03), one payment block per currency, purpose code `SALA`. Employee SWIFT/BIC codes go out as a BIC when they look like one, otherwise as a local clearing code. |

### Columns, tokens and company values

A column picks a field of the payment: employee code, name, bank name, account number, branch/SWIFT, amount, amount in cents, currency, reference, payment date or fixed text. Preamble and trailer lines and "text" columns accept tokens:

| Token | Value |
|---|---|
| `{date:YYYYMMDD}` (any pattern with `YYYY`, `MM`, `DD`) | The payment date |
| `{count}` | Number of payments |
| `{total}` / `{totalCents}` | Total amount in decimals / in cents |
| `{hashFnb}` | FNB's hash total (sum of the recipient accounts plus your own, last 12 digits) |
| `{ownAccount}`, `{corporateId}`, `{payerIfsc}`, `{debitAccount}`, `{debtorName}`, `{debtorAccount}`, `{debtorBic}` and others | The company's own **values**, stored with the layout |

If a layout needs a value that was not filled in, no file is made and the message names the missing value. These company values are the company's own account details, so the audit log records only *which* values are set, never what they are.

The reference on each payment is `SAL-<yyyy-mm>-<employee code>`. Amounts are written with two decimals.

### Presets and how far to trust them

The screen offers starting points. Each is labelled with how much of it is documented.

| Preset | Status | Notes |
|---|---|---|
| Generic CSV, Semicolon with date first, Fixed width with cents | Generic | Our own starting layouts. |
| **ISO 20022 pain.001.001.03** | **Verified** | From the ISO 20022 standard; also listed as accepted in a major bank's documentation. Ask your bank which version and addressing it wants. Needs your company name, paying account and bank BIC. |
| **Union Bank of India NEFT/RTGS text upload** | **Verified** | From the bank's own published format. Needs corporate ID, IFSC, debit account, email and mobile for the upload. Check once that two-decimal amounts are accepted. |
| FNB Zambia online banking payments CSV | Confirm with bank | Columns, lengths and hash rule follow FNB's guide, but the guide does not show every header row: compare with the template in the bank's online banking before the first import. |
| Nigeria NIBSS Pay schedule | Confirm with bank | NIBSS lists the fields but not their order: compare with the template. |

> **Important:** Only ISO 20022 and Union Bank of India are verified. For other banks, such as Zanaco, Absa Zambia, Indo Zambia, ZNBS or the Indian and Kenyan banks, no public layout was found, so the company builds a layout from its own bank's template using the custom layout editor. Always test the first file with the bank.

The files and the ZECHL clearing-house specifications are explained in `docs/integrations/bank-formats.md` in the repository.

## The mobile money list

`GET /payroll/cycles/:id/mobile-money-list` produces a CSV with one row per person paid by mobile money:

```
Employee ID,Name,Network,Mobile number,Amount,Currency,Reference
EMP0007,A. Person,MTN MoMo,0971234567,2450.00,ZMW,Salary 2026-11
```

The file can be uploaded to a bulk-payment service or worked through by hand. Cell values are protected against spreadsheet formula injection. As with the bank file, anyone excluded stops the list unless `allowPartial=true`, and currencies cannot be mixed. The list contains full numbers, so it is generated only for Payroll staff and each generation is audit-logged with a file hash. The preview shows only the last four digits.

## Cash

For cash payments the preview gives the count, total and each person's net amount, and nothing else is produced. No details are required.

## Recording that payment was made

After paying at the bank, a Payroll admin records the date and optionally an amount (see [Payroll overview](/payroll/overview)). The system tells you whether the amount matches the run's total net pay. The record exists so the payroll trail shows when money moved; it is not a bank integration.

## Limits

- No integration with any bank or mobile money operator exists: files are produced for the company to upload.
- Only two preset layouts are verified; others must be checked against the bank's template.
- A file or list leaves people out rather than guessing; fixing the cause (details, checking) is the way to include them.

Next: [Accounting export](/payroll/accounting-export).
