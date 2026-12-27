---
title: Backups and recovery
description: How MarichiHR backs up its database every night, what the backup does and does not protect against, and how to list, verify and restore everything or a single company.
order: 3
---

**In short.** Every night the API reads every collection in the database, compresses it, **encrypts** it and stores it in a separate MongoDB database next to the live one, with a manifest that lists every file and its checksum. The newest 14 days are kept. It protects against mistakes, bad changes and damaged data. It does **not** protect against losing the whole database cluster, so a day should also be copied to another computer from time to time. Restores are always written into a database you name, never over the live one unless you force it.

## Why the system makes its own backups

The MongoDB Atlas free plan has no backups, and MongoDB is the only service the product can rely on being present. So backups are built into the API and need nothing but MongoDB: no file storage, no extra service. The code is `modules/backup/backup.mongo.ts`; the scripts are in `apps/api/scripts/`.

## What is backed up, and how

The scheduled job `backup-nightly` runs every night at **22:30 UTC** (00:30 in Lusaka). It needs the scheduler to be switched on (`JOBS_ENABLED=true`; see [Events and jobs](/architecture/events-and-jobs)). For each run:

1. The job lists every collection in the live database. It skips the internal `system.*` collections and `sandbox_baseline` (the test company's saved copy, which can be rebuilt).
2. Each collection is read in order and cut into **parts**: at most 5,000 records or about 6 MB per part, so no stored file nears MongoDB's 16 MB document limit.
3. Each part is written as one record per line in MongoDB's extended JSON (which keeps dates, ids and numbers exact), **compressed** with gzip, and then **encrypted** with AES-256-GCM using a fresh random IV for every part. The GCM mode also authenticates the data, so a part that was altered cannot be decrypted.
4. The encrypted part is stored in the **backup database**, a separate MongoDB database in the same cluster named `<live name>_backups` (or whatever `BACKUP_DB` says), in a collection `files`.
5. A **manifest** is written for the day: every collection, every part, its size, record count and SHA-256 checksum, plus start and finish times and the total number of records. A summary row is added to a `runs` collection.
6. Runs older than the newest 14 (`BACKUP_KEEP_DAYS`) are deleted, with their files.

A run for the current database is a few megabytes; at the time of writing a day was about 1 MB.

> **Note:** Uploaded files (documents, photos) are **not** in this backup. They live in the file-storage provider, and the database stores only their keys. Back them up with the provider's own tools (for example bucket versioning and a copy to a second bucket).

### The key

The encryption key is `BACKUP_ENCRYPTION_KEY`, or if that is not set, `BANK_ENCRYPTION_KEY`. A SHA-256 of the key text is used as the AES key. Two consequences:

- **Without the key a backup cannot be read.** Keep a copy of the key somewhere that is not the server and not the same place as the backup.
- Because the live database also encrypts bank numbers and identity numbers with `BANK_ENCRYPTION_KEY`, restoring into a system with a *different* key would give a readable database whose encrypted fields are unreadable.

## What it protects against, and what it does not

| Protects against | Does not protect against |
|---|---|
| A wrong bulk change or import | Losing the whole Atlas cluster or the Atlas account (the backups sit in the same cluster) |
| A bug that damaged records | Losing the encryption key |
| Someone deleting data by mistake or on purpose | Loss of uploaded files in storage |
| Needing to look at what data was like on an earlier day | Anything that happened since the last nightly run |

For the first protection the nightly copy is the safety net. For the second, the answer is the **off-cluster copy** described below.

### Recovery targets, honestly

- **Recovery point (how much data can be lost): up to about 24 hours.** The copy is taken once a night, so a failure just before the next run loses the day's work. Point-in-time restore to the minute is not available.
- **Recovery time (how long to be back): not measured.** A restore is a manual procedure run by a person with the key and database access. Its duration depends on database size and has not yet been timed in a drill; the quarterly test below is how it will be measured. Nothing in the repository promises a figure.

## Checking that backups are happening

- **`job_runs`.** The collection holds a row named `backup-nightly` with `lastRunAt`, `lastResult` (day, number of collections, records and parts, old days removed) and `lastError`. `GET /api/v1/system/jobs` (System admin) shows when the job last ran, any error, and when it runs next.
- **The list.** `restore-backup.ts --list` prints the days kept, with finish time and record count.
- **Make one now.** `backup-now.ts` runs the same job on demand; use it to check that the key and permissions work after a change.

## The commands

All run from `apps/api` with `.env` loaded (they use `MONGO_URI` and `MONGODB_DB`).

```
node -r dotenv/config -r ts-node/register/transpile-only scripts/backup-now.ts
node -r dotenv/config -r ts-node/register/transpile-only scripts/restore-backup.ts --list
node -r dotenv/config -r ts-node/register/transpile-only scripts/restore-backup.ts --check 2026-12-27
```

| Action | How |
|---|---|
| **List** days | `restore-backup.ts --list` |
| **Verify** a day | `--check <date>`: reads every part, checks its checksum and record count, decrypts it, and writes nothing |
| **Restore everything** | `--restore <date> --into <database>` |
| **Restore one company** | add `--tenant <company-id>` |
| **Copy a day to another computer** | `backup-download.ts <date> <folder>` saves the encrypted files and manifest to a folder |
| **Verify or restore from that folder** | add `--from <folder>` to `--check` or `--restore` |

## Restoring

### The refusal rule

`--restore` **refuses to write over the live database.** If `--into` names the live database, it stops with an error unless `--force` is added. The intended procedure is:

1. Restore into a **new, empty database** (for example `marichihr_restored`).
2. Look at it: point a test API at it, sign in, open a payslip.
3. Then either switch `MONGODB_DB` to the restored database, or copy specific records back.

Restoring inserts records; it does not merge. Restore into an empty database to avoid duplicate-id errors.

### Every part is checked

For each part the restore recomputes the SHA-256 and compares it with the manifest ("Checksum mismatch: the file is damaged"), decrypts it (a wrong key or a tampered file fails here), and compares the record count with the manifest. A single bad part stops the restore.

### One company only

With `--tenant <company-id>` the restore keeps only that company's records: the company's own record in `tenants`, and in every other collection the rows whose `tenantId` equals it. This is how you recover one company without touching the others.

> **Important:** Some collections link to a company only through the person (for example leave requests and attendance records carry an employee id but no company id). A one-company restore does not include those, because it filters on the company id. For a full recovery of such a company, restore everything into a scratch database and copy those collections by employee. The nightly **test-company reset** uses a more thorough ownership rule for the same reason; the backup restore does not yet.

## Copying a day to another computer

```
node -r dotenv/config -r ts-node/register/transpile-only scripts/backup-download.ts 2026-12-27 D:/marichihr-backups
```

The script writes each encrypted file (path separators turned into `__`) and prints how many files and megabytes it saved. The folder holds only encrypted data, so it is safe to keep on a laptop or an external drive, **as long as the key is kept elsewhere**. Do this monthly, and before any risky operation. The off-cluster copy is what turns "protects against mistakes" into "protects against losing the cluster".

## Quarterly restore test

A backup that has never been restored is only a hope. Every quarter:

1. Pick last night's day and run `--check`.
2. Restore it into a scratch database, start the API against it (`MONGODB_DB` pointing there), sign in, open a payslip and a document.
3. Write down how long each step took. That total is the real recovery time.
4. Run the same check against a folder made by `backup-download.ts`, to prove the off-cluster copy works with the key you keep.

The automated suite `mongo-sandbox-backup.test.js` covers the mechanics: it makes a backup, verifies it, restores everything and one company into a scratch database, checks that a restored payslip is identical, that the stored file is unreadable without the key, that the wrong key and a restore over the live database are refused, and that only the newest days are kept. (A built-in self-check in the backup code also proves that a changed file fails to decrypt.)

## Secrets and configuration

Besides data, a recovery needs the **configuration**: the environment variables in the host (database address, token secrets, encryption key, provider keys). These are not in the backup and not in the repository. Keep a sealed offline copy of the encryption key and the token secrets with the company owner, and store the rest in the host's secret store. See [Configuration](/operations/configuration).

## Limits

- Same-cluster storage (see above) and a 24-hour recovery point.
- Retention is count-based: the newest 14 runs, not 14 calendar days if a night was missed.
- No automatic alert when a backup fails; check `job_runs` or the job list. See [Monitoring](/operations/monitoring).
- The older Postgres setup used Neon's point-in-time restore and a documented Cloud SQL plan (`docs/operations/backup-and-restore.md`); those apply only to that code path.
