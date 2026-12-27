// Makes one backup right now (the same thing the nightly job does) and prints the result. Useful to check that the key works.
//   node -r dotenv/config -r ts-node/register/transpile-only scripts/backup-now.ts
import mongoose from 'mongoose'
import { runBackup } from '../src/modules/backup/backup.mongo'
;(async () => {
  await mongoose.connect(process.env.MONGO_URI!, { dbName: process.env.MONGODB_DB })
  console.log(await runBackup())
  await mongoose.disconnect()
})().catch((e) => { console.log('FAILED:', e.name, e.message, e.Code || e.code || ''); process.exit(1) })
