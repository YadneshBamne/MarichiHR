// Copies one day of backup to a folder on this computer (the encrypted files and the manifest), so there is a copy outside the database cluster.
//   node -r dotenv/config -r ts-node/register/transpile-only scripts/backup-download.ts <date> <folder>
// Restore from that folder later with: scripts/restore-backup.ts --restore <date> --into <database> --from <folder>
import fs from 'fs'
import path from 'path'
import mongoose from 'mongoose'
;(async () => {
  const [date, dir] = process.argv.slice(2)
  if (!date || !dir) throw new Error('Usage: backup-download.ts <date> <folder>')
  await mongoose.connect(process.env.MONGO_URI!, { dbName: process.env.MONGODB_DB })
  const vault = mongoose.connection.getClient().db(process.env.BACKUP_DB || `${process.env.MONGODB_DB}_backups`)
  const run: any = await vault.collection('runs').findOne({ _id: date as any })
  if (!run) throw new Error(`No backup for ${date}`)
  fs.mkdirSync(dir, { recursive: true })
  let bytes = 0
  for (const k of run.files as string[]) {
    const f: any = await vault.collection('files').findOne({ _id: k as any })
    const body = Buffer.from(f.data.buffer ?? f.data)
    fs.writeFileSync(path.join(dir, k.replace(/\//g, '__')), body); bytes += body.length
  }
  console.log(`Saved ${run.files.length} files (${(bytes / 1e6).toFixed(1)} MB) to ${dir}. Keep the encryption key (BANK_ENCRYPTION_KEY or BACKUP_ENCRYPTION_KEY) somewhere safe too: without it the files cannot be read.`)
  await mongoose.disconnect()
})().catch((e) => { console.log('FAILED:', e.message); process.exit(1) })
