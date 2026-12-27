// Saves the sandbox company as it is now, so the nightly reset has something to go back to. Run after seed-sandbox.js (and again after any change you want to keep).
//   node -r dotenv/config -r ts-node/register/transpile-only scripts/sandbox-snapshot.ts [slug]
import mongoose from 'mongoose'
import { snapshotSandbox } from '../src/modules/sandbox/sandbox.mongo'
;(async () => {
  await mongoose.connect(process.env.MONGO_URI!, { dbName: process.env.MONGODB_DB })
  const slug = process.argv[2] || 'marichihr-sandbox'
  const t: any = await mongoose.connection.collection('tenants').findOne({ slug })
  if (!t) throw new Error(`No company with slug "${slug}" in ${process.env.MONGODB_DB}`)
  console.log(slug, await snapshotSandbox(String(t._id)))
  await mongoose.disconnect()
})().catch((e) => { console.log('FAILED:', e.message); process.exit(1) })
