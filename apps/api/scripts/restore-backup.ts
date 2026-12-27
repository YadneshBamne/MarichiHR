// Lists, checks or restores the nightly database backups.
//   node -r dotenv/config -r ts-node/register/transpile-only scripts/restore-backup.ts --list
//   ... --check <date>                              read and verify every file, write nothing
//   ... --restore <date> --into <database> [--tenant <companyId>] [--force]
//   ... add --from <folder> to read a folder made by backup-download.ts instead of the database
// By default a restore refuses to write over the live database; restore into a new one, look, then switch the connection or copy back.
import mongoose from 'mongoose'
import { listBackups, restoreBackup } from '../src/modules/backup/backup.mongo'
const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined }
;(async () => {
  await mongoose.connect(process.env.MONGO_URI!, { dbName: process.env.MONGODB_DB })
  if (process.argv.includes('--list')) console.table(await listBackups())
  else if (arg('--check')) console.log(await restoreBackup({ date: arg('--check')!, check: true, fromDir: arg('--from') }))
  else if (arg('--restore')) console.log(await restoreBackup({ date: arg('--restore')!, into: arg('--into'), tenantId: arg('--tenant'), fromDir: arg('--from'), force: process.argv.includes('--force') }))
  else console.log('Use --list, --check <date> or --restore <date> --into <database>')
  await mongoose.disconnect()
})().catch((e) => { console.log('FAILED:', e.message); process.exit(1) })
