import crypto from 'crypto'
import zlib from 'zlib'
import mongoose from 'mongoose'
import { storage, storageConfigured } from '../../infrastructure/storage/storage'

// Our own nightly backup of the whole database (MongoDB API only), so we do not depend on the database host's plan (the free Atlas plan has no backups).
// Every night each collection is read, compressed, ENCRYPTED (AES-256-GCM) and put in the private file storage under backups/<date>/, with a manifest that
// lists every file with its size and checksum. The newest 14 days are kept. Restoring reads the manifest, checks every file, and writes the data into a
// database you name (never straight over the live one unless forced), either everything or just one company.
// The key is BACKUP_ENCRYPTION_KEY, else BANK_ENCRYPTION_KEY: without that key a backup cannot be read, so keep it safe.
const db = () => mongoose.connection.db!
const EJSON = () => (mongoose.mongo as any).BSON.EJSON as { stringify(v: unknown, o?: object): string; parse(s: string, o?: object): any }
const SKIP = new Set(['sandbox_baseline'])
const PART_DOCS = 5000
const KEEP_DAYS = () => Math.max(1, Number(process.env.BACKUP_KEEP_DAYS) || 14)
const dayOf = (d = new Date()) => d.toISOString().slice(0, 10)

function key(): Buffer {
  const k = process.env.BACKUP_ENCRYPTION_KEY || process.env.BANK_ENCRYPTION_KEY
  if (!k) throw new Error('Backups need BACKUP_ENCRYPTION_KEY (or BANK_ENCRYPTION_KEY) so they can be encrypted')
  return crypto.createHash('sha256').update(k).digest()
}
export function seal(plain: Buffer, k = key()): Buffer {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv)
  const enc = Buffer.concat([c.update(plain), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), enc])
}
export function unseal(sealed: Buffer, k = key()): Buffer {
  const d = crypto.createDecipheriv('aes-256-gcm', k, sealed.subarray(0, 12)); d.setAuthTag(sealed.subarray(12, 28))
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()])
}
const pack = (docs: unknown[]) => seal(zlib.gzipSync(Buffer.from(docs.map((d) => EJSON().stringify(d, { relaxed: false })).join('\n'), 'utf8')))
const unpack = (sealed: Buffer): any[] => zlib.gunzipSync(unseal(sealed)).toString('utf8').split('\n').filter(Boolean).map((l) => EJSON().parse(l, { relaxed: false }))

export async function runBackup(now = new Date()) {
  if (!storageConfigured()) throw new Error('File storage is not set up, so there is nowhere to put the backup')
  const store = storage(), date = dayOf(now), started = new Date()
  const names = (await db().listCollections().toArray()).map((c) => c.name).filter((n) => !SKIP.has(n) && !n.startsWith('system.')).sort()
  const collections: { name: string; docs: number; parts: { key: string; bytes: number; docs: number; sha256: string }[] }[] = []
  for (const name of names) {
    const entry = { name, docs: 0, parts: [] as { key: string; bytes: number; docs: number; sha256: string }[] }
    const cur = db().collection(name).find({})
    let batch: unknown[] = []
    const flush = async () => {
      if (!batch.length) return
      const body = pack(batch), k = `backups/${date}/${name}.${entry.parts.length + 1}.bin`
      await store.put(k, body, 'application/octet-stream')
      entry.parts.push({ key: k, bytes: body.length, docs: batch.length, sha256: crypto.createHash('sha256').update(body).digest('hex') })
      entry.docs += batch.length; batch = []
    }
    for await (const doc of cur) { batch.push(doc); if (batch.length >= PART_DOCS) await flush() }
    await flush()
    collections.push(entry)
  }
  const manifest = { date, startedAt: started.toISOString(), finishedAt: new Date().toISOString(), database: db().databaseName, collections, totalDocs: collections.reduce((n, c) => n + c.docs, 0) }
  await store.put(`backups/${date}/manifest.json`, Buffer.from(JSON.stringify(manifest)), 'application/json')
  await db().collection('backup_runs').replaceOne({ _id: date as any }, { _id: date, ...manifest, files: collections.flatMap((c) => c.parts.map((p) => p.key)).concat(`backups/${date}/manifest.json`) } as any, { upsert: true })
  // keep the newest KEEP_DAYS days
  const runs: any[] = await db().collection('backup_runs').find({}).sort({ _id: -1 }).toArray()
  let removed = 0
  for (const old of runs.slice(KEEP_DAYS())) {
    for (const f of old.files ?? []) await store.remove(f).catch(() => null)
    await db().collection('backup_runs').deleteOne({ _id: old._id }); removed++
  }
  return { date, collections: collections.length, docs: manifest.totalDocs, parts: collections.reduce((n, c) => n + c.parts.length, 0), oldDaysRemoved: removed }
}

// The nightly job
export const backupNightly = () => runBackup()

export async function listBackups() {
  const runs: any[] = await db().collection('backup_runs').find({}).sort({ _id: -1 }).project({ files: 0, collections: 0 }).toArray()
  return runs.map((r) => ({ date: r._id, finishedAt: r.finishedAt, docs: r.totalDocs, database: r.database }))
}

// Read a backup. into = the database to write to; check = only read and verify (writes nothing). tenantId = only that company's records.
export async function restoreBackup(o: { date: string; into?: string; check?: boolean; tenantId?: string; force?: boolean; only?: string[] }) {
  const store = storage()
  const manifest = JSON.parse((await store.get(`backups/${o.date}/manifest.json`)).toString('utf8'))
  const live = db().databaseName
  const target = o.check ? null : mongoose.connection.getClient().db(o.into || '')
  if (!o.check) {
    if (!o.into) throw new Error('Say which database to restore into')
    if (o.into === live && !o.force) throw new Error(`Refusing to write over the live database "${live}". Restore into another database, or pass force.`)
  }
  let docs = 0, files = 0
  for (const c of manifest.collections as any[]) {
    if (o.only && !o.only.includes(c.name)) continue
    for (const p of c.parts) {
      const body = await store.get(p.key)
      if (crypto.createHash('sha256').update(body).digest('hex') !== p.sha256) throw new Error(`Checksum mismatch in ${p.key}: the file is damaged`)
      const rows = unpack(body)
      if (rows.length !== p.docs) throw new Error(`${p.key} holds ${rows.length} records, expected ${p.docs}`)
      files++
      const keep = o.tenantId ? rows.filter((r) => (c.name === 'tenants' ? r._id === o.tenantId : r.tenantId === o.tenantId)) : rows
      docs += keep.length
      if (target && keep.length) await target.collection(c.name).insertMany(keep, { ordered: false })
    }
  }
  return { date: o.date, files, docs, checkedOnly: !!o.check, into: o.into ?? null }
}

if (require.main === module) {
  const plain = Buffer.from('hello backup')
  console.assert(unseal(seal(plain)).equals(plain), 'seal and unseal round-trip')
  const k2 = crypto.createHash('sha256').update('other').digest()
  let failed = false; try { unseal(seal(plain), k2) } catch { failed = true }
  console.assert(failed, 'the wrong key cannot read a backup')
  const tampered = seal(plain); tampered[tampered.length - 1] ^= 1
  failed = false; try { unseal(tampered) } catch { failed = true }
  console.assert(failed, 'a changed file is detected')
  console.log('backup self-check done')
}
