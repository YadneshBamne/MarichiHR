---
title: Data protection
description: What is encrypted and how, how passwords and tokens are stored, key handling, file storage, privacy requests, retention periods and data minimisation.
order: 4
---

**In short.** The most sensitive values are encrypted *inside* the database with AES-256-GCM, a modern authenticated cipher, using a key that lives only in the host's settings, so a copy of the database alone does not reveal bank numbers, authenticator secrets or face readings. Passwords are hashed with bcrypt, and one-time links and API keys are stored only as hashes. Files sit in private storage behind links that expire in about a minute. Data with a legal or privacy life span is removed by scheduled jobs, and personal data can be exported or erased on request.

The shared code is `apps/api/src/shared/utils/crypto.ts`. Everything below was checked against the code in `apps/api/src/`.

## Field encryption (AES-256-GCM)

`encryptField(plain)` produces `v1:` followed by base64 of a random 12-byte IV, the 16-byte authentication tag and the ciphertext. GCM is *authenticated* encryption: if anyone alters a stored value, or the key is wrong, decryption fails loudly ("data was tampered with or the encryption key is wrong") instead of returning garbage. Each value gets its own fresh random IV, so the same account number encrypts to different text every time. The `v1:` prefix leaves room to introduce a new format later.

### What is encrypted

| Value | Collection | Notes |
|---|---|---|
| Bank account number | employees | The API never returns it. The person, payroll admins and (in scope) HR see only `bankAccountLast4`. |
| Mobile money number | employees | Same: only the last four digits leave the server. |
| Identity document numbers | employee identities | Also stored with a keyed hash (`lookupHash`) so duplicates can be found without decrypting. |
| MFA secret | users | The authenticator seed. Recovery codes are SHA-256 hashes, not encrypted. |
| SSO client secret | tenant SSO settings | Never returned; the page shows only that a secret is set. |
| Webhook signing secret | webhooks | Shown once when created, then only decrypted internally to sign deliveries. |
| ERP connection settings and tokens | connection records | Encrypted JSON (`store.mongo.ts`). |
| Face readings | face enrolments | A list of 1,024 numbers per reading, not a photo; encrypted. See below. |
| Backups | backup vault | Every file, with its own key derivation (below). |

### The keys

| Setting | Purpose |
|---|---|
| `BANK_ENCRYPTION_KEY` | 64 hex characters (32 bytes). The field-encryption key for everything in the table above, and also the key for the keyed hashes of API keys and identity numbers. The API refuses to start an encryption call without a valid one. |
| `BACKUP_ENCRYPTION_KEY` | Optional separate key for backups. If it is not set, the backup falls back to `BANK_ENCRYPTION_KEY`. The text is hashed with SHA-256 to make the cipher key. |
| `JWT_ACCESS_SECRET` | Signs access tokens (and the five-minute MFA token, with a suffix). |
| `JWT_REFRESH_SECRET` | Listed in the configuration, but the code does not use it: refresh tokens are random values kept in the database, not signed tokens. |

Keys exist only as environment settings on the host (Railway) and in the owner's own secure notes. They are never in the repository, never in logs, and never in the documentation.

> **Important:** `BANK_ENCRYPTION_KEY` must never change for existing data, and it must be backed up somewhere safe and separate. If it is lost, every encrypted value is **unrecoverable**: bank numbers would have to be re-entered, MFA would have to be re-enrolled, SSO and webhook secrets re-issued, and API keys re-created (their hashes depend on the key). Encrypted backups made with it could not be read either, unless a separate `BACKUP_ENCRYPTION_KEY` was used.

> **Not built yet:** automatic key rotation. Changing the key requires re-encrypting the data in a controlled migration; there is no tool for it today.

## Passwords, tokens and one-time values

| Secret | Stored as |
|---|---|
| Password | bcrypt hash, cost 12 (`bcryptjs`) |
| Refresh token | Random 512-bit value kept only in the browser; `refresh_tokens` holds its SHA-256 fingerprint (see [Authentication](/security/authentication)) |
| Password reset and welcome link | SHA-256 of a random 256-bit token; single use; TTL index removes old rows |
| MFA recovery codes | SHA-256 of the code (normalised), eight per person, each usable once |
| API key (`mhr_...`) | Keyed HMAC-SHA-256 of the key, plus a 12-character prefix to recognise it in lists. Shown once. |
| Temporary password issued by HR | Hashed like any password; shown once to HR; the user is forced to change it |

None of these is ever returned by an API after creation, and none is written to the audit log.

## Encryption in transit and at rest

**In transit.** Browsers reach the web app (Vercel) and the API (Railway) over HTTPS, and the API reaches MongoDB Atlas and Redis over TLS. Outbound webhooks are https only. Inside the API, the `helmet` middleware sets the standard protective headers.

**At rest.** The database host (MongoDB Atlas) and the file storage provider encrypt their disks. That is provided by the hosts and is not something the application configures or can prove from code. On top of it, the application encrypts the specific sensitive fields above, so they stay protected even from someone who can read the database but not the host settings.

## Files and documents

Employee documents, expense receipts, helpdesk attachments, CVs, proof photos and similar files are held in **private** S3-compatible object storage (`STORAGE_PROVIDER=s3`, or Cloudinary in private mode) through one interface (`apps/api/src/infrastructure/storage/storage.ts`).

- Files are **never public**. A download is a signed link that expires after **60 seconds** and is created only after an access check; each download of an employee document is written to the audit log.
- Keys include the company id, so paths are separate per company.
- On upload, the file's own first bytes decide its type, not its name or the browser's claim (`sniff()` in `documents.service.ts`): PDF, JPEG, PNG, WebP and Word documents are accepted; anything else is refused. Employee documents are limited to 10 MB, receipts and helpdesk files to 5 MB. Public CV uploads accept only PDF and Word and check the signature as well.
- Who may see a document is explicit: HR chooses whether the person may see it. Managers do not see employee documents. Helpdesk staff can mark a file *internal*, hidden from the requester.
- Files are **not** encrypted by the application. See the limits below.

## Face readings and location data

Optional features keep especially sensitive data, so they are built to keep as little as possible:

- **Face matching** works in the browser. The browser turns a face into 1,024 numbers; the server only compares numbers and stores them **encrypted**. No photo is needed for matching. It never blocks a clock-in; it only flags it.
- Clock-in **proof photos** are deleted after each company's retention period (default 90 days, adjustable from 7 to 730 days) by the `geomark-purge` job. Face data of people who have left is deleted by the same job.
- **GPS tracking** points are deleted after the retention period (default 30 days) by the `tracking-purge` job. Tracking applies only to the people HR names, only inside the hours HR sets, and viewing a trail is written to the audit log.
- Biometric **terminals** send only who and when. Fingerprint and face templates, user lists and photos are never requested and are dropped if sent.

## Privacy requests: export and erasure

Under data-protection laws such as Zambia's Data Protection Act 2021, people can ask for their data (`privacy.service.ts`):

- **Export.** The person, or HR on their behalf, gets a JSON copy of their personal data: profile, addresses, family, education, identity documents (last four digits only), leave, recent attendance and document list. Pay appears only for the person themself or payroll. Full bank and identity numbers are never included.
- **Erasure.** After a person has left, HR (never the requester, never on themself) can approve an erasure. The employee's personal details are replaced with "Former employee" and their employee code, documents are deleted from storage, the login is closed for good, tokens are removed, and bank details are cleared. **Pay, tax, leave and attendance records are kept** under the employee code for the legal retention period, because payroll law requires them. The decision and what was kept are audit-logged.

## Retention periods

| Data | Kept for | Mechanism |
|---|---|---|
| Audit log | 7 years | `audit-seal` job removes sealed entries older than that |
| Grievances (closed) | 7 years by default; a system administrator can set 1 to 15 | `grievance-retention` job deletes case, messages and files |
| Clock-in proof photos | 90 days by default (7 to 730) | `geomark-purge` job |
| Face readings | While the person is employed; deleted when they leave | `geomark-purge` job |
| GPS tracking points | 30 days by default | `tracking-purge` job |
| Backups | 14 newest days (`BACKUP_KEEP_DAYS`) | `backup-nightly` job |
| Password reset links | Expire in 1 hour or 7 days; rows removed after a day | TTL index |
| Pay, tax, leave, attendance | The legal retention period | Kept even after erasure, under the employee code |

## Minimising personal data in responses and logs

- **No account numbers outside the encryption layer.** A response filter (`redact.middleware.ts`) removes the key `bankAccountNo` from any JSON response, as defence in depth; services return only `bankAccountLast4`.
- **The audit log never holds secrets or account numbers.** On read, any field whose name looks like a password, secret, token, account number or MFA value is masked, and for people who may not see pay, every number is masked (see [Audit log](/security/audit-log)). Bank-layout company values are logged only as "which are set", never the values.
- **The integration API returns work details only** (name, work email, department, title, manager, dates): no personal, identity, pay or bank data.
## CSV and spreadsheet safety

A spreadsheet cell that starts with `=`, `+`, `-` or `@` can run as a formula when someone opens an export in Excel or Sheets. Every CSV export neutralises such cells by prefixing an apostrophe (`formulaSafe()` in `shared/utils/csv.ts`), while leaving ordinary numbers and phone numbers alone.

## Deleted and archived data

The system avoids hard deletion. Records use an `active` flag ("archived") rather than being erased, so history, payroll and audit trails stay intact. An archived person keeps their record but their login ends and their tokens are revoked at once. Hard deletion happens only by the retention jobs above, an approved privacy erasure, or a company's own deliberate removal of files it uploaded.

## Limits

- **Documents are not encrypted by the application**, only by the storage provider's encryption at rest and by private access. A person with the storage credentials could read them.
- **No key rotation tool** and no hardware security module; the key is an environment setting.
- Face matching thresholds are starting points and have not been measured on a large real population.
- Backups are encrypted but live in the same cluster as the data; see [Backups](/operations/backups).
