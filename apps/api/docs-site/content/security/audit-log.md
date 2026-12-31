---
title: Audit log
description: What the audit log records, the shape of an entry, who can read it, how the hash chain makes tampering detectable, retention, exports and how sensitive values are kept out.
order: 5
---

**In short.** Every sensitive action (a sign-in, a role change, a payroll approval, a bank check, an export) writes a row to the audit log saying who did what, to which record, when, and from where. A background job links the rows together with SHA-256 hashes so that editing or deleting a row afterwards can be detected, and the Audit page has a **Verify** check that re-walks the chain. People who may not see pay see the log with every number masked. Entries are kept for seven years.

Code: `apps/api/src/modules/audit/audit.router.ts` (the page and exports), `audit-chain.mongo.ts` (sealing and verifying), `apps/api/src/shared/utils/auditSignIn.mongo.ts` (sign-in rows), and `audit-seal` in `apps/api/src/infrastructure/jobs/jobs.ts`.

## What is recorded

Modules write an audit row at the moment they do something that matters. The log is not a full request log (it does not record every read); it records **decisions and changes**. Typical actions:

| Area | Example actions |
|---|---|
| Sign-in and accounts | `SIGNED_IN` (with method: password, mfa, google or sso), `LOGIN_FAILED_REPEATED`, `ACCOUNT_LOCKED`, `PASSWORD_CHANGED`, `PASSWORD_RESET`, `MFA_ENABLED`, `MFA_DISABLED`, `MFA_RECOVERY_CODE_USED` |
| Access control | role and login changes, `HR_SCOPE_CHANGED`, `SECURITY_POLICY_CHANGED` |
| Payroll | `PAYROLL_CYCLE_APPROVED`, `PAYROLL_CYCLE_FINANCE_APPROVED`, `PAYROLL_SIGNED_OFF`, contract state changes (`CONTRACT_RUNNING` and so on), `SALARY_REVISION_REJECTED` |
| Money details | `BANK_DETAILS_UPDATED`, `BANK_DETAILS_VERIFIED` (with what it was checked against, never the number) |
| Approvals | `SELF_APPROVAL`, `APPROVALS_DELEGATED`, overrides with the reason |
| Integrations | `API_KEY_CREATED`, `API_KEY_REVOKED`, `WEBHOOK_CREATED`, `WEBHOOK_UPDATED` |
| Privacy and data | `PERSONAL_DATA_ERASED`, `ERASURE_REJECTED`, `AUDIT_LOG_EXPORTED`, document downloads, `GPS_TRAIL_VIEWED`, retention changes |
| Public forms | `CANDIDATE_APPLIED`, `CANDIDATE_EMAIL_SENT` (with no user, because the actor is outside the company) |

Only one failed-sign-in pattern is logged: the **5th** failure on a real account (`LOGIN_FAILED_REPEATED`) and the **10th**, when the account locks (`ACCOUNT_LOCKED`). A single wrong password, and attempts against emails that do not exist, are not recorded, which keeps the log readable and does not let a stranger fill it. Sign-in rows are written with a three-second limit and never block the sign-in.

## The shape of an entry

Entries live in the `audit_logs` collection, one per row, always with the company id:

```json
{
  "_id": "7d3c...",
  "tenantId": "<company-id>",
  "userId": "<user-id>",
  "action": "BANK_DETAILS_VERIFIED",
  "entityType": "employee",
  "entityId": "<employee-id>",
  "oldValue": null,
  "newValue": { "bankName": "Example Bank", "checkedAgainst": "bank letter", "proofFiles": 1 },
  "ipAddress": "203.0.113.7",
  "userAgent": "Mozilla/5.0 ...",
  "createdAt": "2026-11-20T09:14:03.000Z",
  "seal": { "n": 1412, "prev": "9f2a...", "hash": "c41b..." }
}
```

`oldValue` and `newValue` hold a before and after (or just the facts of the event). The Audit page turns them into a field-by-field list of changes. `ipAddress` and `userAgent` are filled for sign-ins and requests where a client is known; some background actions have a null `userId` (the system or an outside visitor). The `seal` appears only after the sealing job has run.

## Who can read it

The Audit page and its endpoints (`/api/v1/audit`) require the `audit:read` permission, which is held by **HR administrators, compliance officers and system administrators**. Managers, payroll administrators and employees cannot open it. (A payroll administrator sees the history of payroll through the payroll pages themselves.) The log is scoped to the signed-in person's company, always.

The page offers filters by date range, person, area (entity type), record and action text, plus facet lists of the areas, actions and people that actually appear. It pages 50 entries at a time (up to 100). Records are shown with human labels (an employee's name and code, a policy's title, a payroll month) fetched in one batch per type, and a person who has been deleted shows as "Former user".

### Pay figures are hidden from people who may not see pay

HR administrators and system administrators read the audit log, yet must not be able to work out a salary from it. So the log is **redacted on the way out** (`redactFor()` in `audit.router.ts`):

1. **Secrets are always masked**, for everyone: any field whose name looks like a password, secret, token, account number, bank account (except `last4`) or MFA value shows as `••••`.
2. **For anyone who is not a payroll administrator or compliance officer**, pay-like fields (wage, CTC, salary, arrears, increase, amount, from, to, change percent) are masked, and so is **every other number or numeric text**, because any module might log a total, a rate or a bonus. A short list of harmless counters (counts, days, years, versions, page sizes and the like) is left visible so the log stays useful.

The masking is applied to both `oldValue` and `newValue` when the page or the CSV is built, so it cannot be bypassed by exporting.

## The hash chain

A plain log can be edited by anyone with database access, and nobody would know. MarichiHR adds **tamper evidence** (MongoDB API, `audit-chain.mongo.ts`).

**Sealing.** The `audit-seal` job runs every ten minutes for every company (the scheduled-jobs runner is opt-in on the MongoDB API: it runs only where `JOBS_ENABLED=true`). It takes entries that have no seal, oldest first, and for each one:

1. gives it the next sequence number `n` for that company;
2. computes `hash = SHA-256(previousHash + a stable, sorted JSON of the entry's id, tenant, user, action, entity, old value, new value and time)`;
3. stores `seal: { n, prev, hash }` on the entry and moves the company's chain head (`audit_chain`) forward, with an atomic compare-and-set so two runs cannot both claim the same number.

Because each hash includes the one before it, changing any past entry changes its hash and breaks every link after it.

```mermaid
flowchart LR
    A[Anchor] --> E1[Entry 1 hash 1]
    E1 --> E2[Entry 2 hash 2]
    E2 --> E3[Entry 3 hash 3]
    E3 --> H[Chain head: count and last hash]
```

**Verifying.** `GET /api/v1/audit/verify` (the **Verify** button on the Audit page) walks the sealed entries in order and reports `intact: true` or a list of up to ten problems, each with the entry number and a reason:

- *"its content was changed after it was written"*: the recomputed hash does not match;
- *"does not follow the entry before it"*: the previous-hash link is wrong;
- *"entries N to M are missing (removed)"*: a gap in the numbering;
- *"the newest entries are missing (removed)"* or *"the end of the log does not match its record"*: the tail or head has been cut.

The result also says how many entries are sealed, how many are still **pending** (written but not yet sealed), and the date the chain starts from.

### Honest limits of the chain

- An entry written and changed **within the ten minutes before it is sealed** is not covered.
- Someone with **full database access** could rebuild the whole chain consistently. The check proves the log was not quietly edited through the application or by a partial edit; it is not a notarised ledger kept outside the system.
- The verify check is available only on the MongoDB API (the production system).
- The audit log is append-only by design of the application: there is no endpoint to edit or delete an entry. That is a property of the code, not a database permission.

## Retention and removal

Entries are kept for **seven years** (`RETENTION_YEARS`). The same job removes the oldest sealed entries beyond that, but only an unbroken run from the start of the chain; the hash of the last removed entry becomes the chain's new **anchor**, so the remaining chain still verifies. Removal and the chain are per company. Backups hold the log as they find it each night; see [Backups](/operations/backups).

## Exports

`GET /api/v1/audit/export` produces a CSV with the time (UTC), who, action, area, record, record id, a readable list of changes and the IP address, using the same filters as the page.

- An export is itself recorded (`AUDIT_LOG_EXPORTED`, with the row count and the filters).
- The CSV is redacted exactly like the page, and every cell is made **formula-safe** so a crafted value cannot run in Excel.
- A file holds at most **5,000** entries. If more match, the last line says `NOT COMPLETE` and names the next part, and the response headers `X-Export-More: true` and `X-Export-Part: n` say the same, so nobody mistakes a partial file for a complete record. Ask for `?part=2` to continue, or narrow the dates.

## Keeping sensitive values out

Three layers keep secrets out of the log:

1. **At the source.** Modules record the facts of an event, not the values. A bank check logs the bank name and what it was checked against, not the account number. A bank-file layout logs which company values are set, not what they are. Passwords, tokens and codes are never passed to the audit call.
2. **On the way out**, the name-based masking above removes anything that slipped through.
3. **For pay**, the number masking for non-pay roles.

## What it does not do

- It does not log every read of data. Reads are recorded only where they are sensitive (document downloads, viewing a GPS trail).
- It does not stream to an external system (SIEM) or keep a copy outside the database.
- HR business partners (HR admins limited to some departments) see only the entries about people in their departments. They do not see company settings, pay, other departments, or the seal check. Company-wide readers (System admins, Compliance officers, and HR admins with no departments set) see everything.
