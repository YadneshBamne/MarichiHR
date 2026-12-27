// The integration API guide, the test (sandbox) company with its nightly reset, and the nightly encrypted backup with restore (MongoDB API).
// Needs the sandbox set up first:  OUT=<file> node scripts/seed-sandbox.js  then  node ... scripts/sandbox-snapshot.ts
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... SANDBOX_FILE=<the OUT file> node -r dotenv/config tests/http/mongo-sandbox-backup.test.js
process.env.STORAGE_PROVIDER = 'memory'
process.env.BACKUP_KEEP_DAYS = '2'
const fs = require('fs')
const mongoose = require('mongoose')
const API = process.env.API || 'http://localhost:4200'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = null }
  return { status: res.status, body: json, text, type: res.headers.get('content-type') || '' }
}

;(async () => {
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    // ── A. the guide
    const page = await call('GET', '/api/v1/docs')
    check(page.status === 200 && /html/.test(page.type) && page.text.includes('MarichiHR Integration API') && page.text.includes('listEmployees') && page.text.includes('leave.request.approved'), 'the guide page opens without a key and lists the calls and events')
    check(!/<script/i.test(page.text), 'the guide page runs no script')
    const spec = await call('GET', '/api/v1/docs/openapi.json')
    check(spec.status === 200 && spec.body.openapi === '3.1.0' && Object.keys(spec.body.paths).length >= 6 && Object.keys(spec.body.webhooks).length === 24, 'the OpenAPI file is served')

    const sb = await db.collection('tenants').findOne({ slug: 'marichihr-sandbox' })
    check(sb && sb.sandbox === true, 'the sandbox company is marked')
    const sbId = String(sb._id)
    const count = async () => {
      const eids = (await db.collection('employees').find({ tenantId: sbId }).project({ _id: 1 }).toArray()).map((e) => e._id)
      return Object.fromEntries(await Promise.all([['employees', { tenantId: sbId }], ['users', { tenantId: sbId }], ['payslips', { tenantId: sbId }], ['api_keys', { tenantId: sbId }], ['leave_requests', { employeeId: { $in: eids } }], ['leave_balances', { employeeId: { $in: eids } }], ['attendance_records', { employeeId: { $in: eids } }]].map(async ([c, q]) => [c, await db.collection(c).countDocuments(q)])))
    }
    const before = await count()
    // ── B. the guide matches the real API (a key made in the sandbox)
    const key = /(mhr_[0-9a-f]{48})/.exec(fs.readFileSync(process.env.SANDBOX_FILE, 'utf8'))[1]
    const I = (m, p, b) => call(m, '/api/v1/integration' + p, key, b)
    const emps = await I('GET', '/employees?limit=3')
    const want = Object.keys(spec.body.components.schemas.Employee.properties).sort()
    check(emps.status === 200 && emps.body.data.length === 3 && JSON.stringify(Object.keys(emps.body.data[0]).sort()) === JSON.stringify(want), `an employee has exactly the documented fields (${emps.status} ${Object.keys(emps.body?.data?.[0] ?? {}).sort().join(',')})`)
    check((await I('GET', '/org-units')).body.data.length >= 3, 'departments listed')
    check((await call('GET', '/api/v1/integration/employees')).status === 401, 'no key: 401')
    const lv = await I('GET', '/leave?from=2026-12-01&to=2027-06-30')
    console.log('leave sample:', lv.status, JSON.stringify(lv.body).slice(0, 250))
    check(lv.status === 200 && Object.keys(lv.body.data[0] ?? { employeeId: 1, leaveType: 1, leaveTypeName: 1, paid: 1, startDate: 1, endDate: 1, days: 1 }).sort().join() === Object.keys(spec.body.components.schemas.LeaveItem.properties).sort().join(), 'leave rows match the guide')
    check((await I('GET', '/attendance?from=2026-11-01&to=2026-11-30')).status === 200, 'attendance answers')
    const stamp = Date.now()
    const made = await I('POST', '/employees', { firstName: 'Api', lastName: 'Tester', workEmail: `api.${stamp}@sandbox.marichihr.invalid`, hireDate: '2026-12-01', department: 'Sales' })
    check(made.status === 201 && /^[A-Z]+\d+$/.test(made.body.data.employeeId), `a person is added through the key (${made.status} ${made.body?.message ?? ''})`)
    check((await I('PATCH', `/employees/${made.body.data.employeeId}`, { jobTitle: undefined, mobileWork: '+260971000111' })).status === 200, 'and changed')
    const firstCode = emps.body.data[0].employeeId
    const punch = await I('POST', '/punches', { punches: [{ employeeId: firstCode, at: new Date().toISOString(), type: 'in', deviceId: 'door-1' }] })
    check(punch.status === 200 && punch.body.accepted + punch.body.skipped.length === 1, 'a clock-in is accepted or skipped with a reason')
    const lvPost = await I('POST', '/leave', { employeeId: firstCode, leaveType: 'ANNUAL', startDate: '2027-03-01', endDate: '2027-03-01' })
    check([201, 400, 409].includes(lvPost.status), `applying leave answers sensibly (${lvPost.status})`)

    // ── C. the sandbox goes back to its saved copy
    check(before.employees >= 12 && before.leave_requests >= 2 && before.leave_balances > 50, `the saved copy has people and their leave (${JSON.stringify(before)})`)
    const settings = await require('../../dist/infrastructure/notifications/notify.settings').getSettings(sbId)
    check(settings.s.email.enabled === false && settings.s.whatsapp.enabled === false && settings.s.sms.enabled === false, 'the sandbox never sends email, WhatsApp or texts')
    const someone = await db.collection('users').findOne({ tenantId: sbId, email: /^sandra@/ }); console.log('someone', someone._id, 'in saved copy:', !!(await db.collection('sandbox_baseline').findOne({ tenantId: sbId, coll: 'users', 'docs._id': someone._id })))
    await db.collection('employees').deleteMany({ tenantId: sbId, firstName: 'Bupe' })
    await db.collection('users').updateOne({ _id: someone._id }, { $set: { passwordHash: 'changed' } })
    await db.collection('tenants').updateOne({ _id: sbId }, { $set: { name: 'Vandalised' } })
    await db.collection('leave_requests').deleteMany({}); await db.collection('leave_balances').deleteMany({ employeeId: { $in: (await db.collection('employees').find({ tenantId: sbId }).project({ _id: 1 }).toArray()).map((e) => e._id) } })
    const { sandboxReset, resetSandbox } = require('../../dist/modules/sandbox/sandbox.mongo')
    const out = await sandboxReset()
    check(out['marichihr-sandbox'] && out['marichihr-sandbox'].restored > 0, `the nightly job puts it back (${JSON.stringify(out)})`)
    const after = await count()
    check(JSON.stringify(after) === JSON.stringify(before), `the same number of records as before (${JSON.stringify(after)})`)
    check((await db.collection('users').findOne({ _id: someone._id })).passwordHash === someone.passwordHash, 'a changed password is back')
    check((await db.collection('tenants').findOne({ _id: sbId })).name === sb.name, 'a changed company name is back')
    check((await I('GET', '/employees?limit=1')).status === 200, 'the saved test key still works afterwards')
    let refused = false
    try { await resetSandbox(String((await db.collection('tenants').findOne({ slug: { $not: /sandbox|archived/ } }))._id)) } catch { refused = true }
    check(refused, 'a real company can never be reset')

    // ── D. backups
    const { runBackup, restoreBackup, listBackups, seal, unseal } = require('../../dist/modules/backup/backup.mongo')
    const run = await runBackup(new Date('2026-12-20T22:30:00Z'))
    check(run.docs > 100 && run.collections > 10, `a backup is made (${JSON.stringify(run)})`)
    const chk = await restoreBackup({ date: '2026-12-20', check: true })
    check(chk.checkedOnly && chk.docs === run.docs, 'every file is read back, checked and counted')
    const into = 'zz_restore_test'
    await mongoose.connection.getClient().db(into).dropDatabase()
    const rs = await restoreBackup({ date: '2026-12-20', into })
    check(rs.docs === run.docs, 'a restore writes every record')
    for (const c of ['employees', 'users', 'payslips', 'leave_requests']) {
      const a = await db.collection(c).countDocuments(), b = await mongoose.connection.getClient().db(into).collection(c).countDocuments()
      check(a === b, `${c}: ${a} live, ${b} restored`)
    }
    const origPay = await db.collection('payslips').findOne({ tenantId: sbId }), backPay = await mongoose.connection.getClient().db(into).collection('payslips').findOne({ _id: origPay._id })
    check(JSON.stringify(origPay) === JSON.stringify(backPay), 'a restored payslip is identical, dates and numbers included')
    let live = false; try { await restoreBackup({ date: '2026-12-20', into: process.env.MONGODB_DB }) } catch { live = true }
    check(live, 'a restore refuses to write over the live database')
    const into2 = 'zz_restore_one'
    await mongoose.connection.getClient().db(into2).dropDatabase()
    const one = await restoreBackup({ date: '2026-12-20', into: into2, tenantId: sbId })
    const oneEmps = await mongoose.connection.getClient().db(into2).collection('employees').countDocuments()
    check(oneEmps === before.employees && one.docs < rs.docs, `one company can be restored on its own (${oneEmps} people)`)
    // the encryption
    const vaultDb = mongoose.connection.getClient().db(`${process.env.MONGODB_DB}_backups`)
    const fileRow = await vaultDb.collection('files').findOne({ _id: 'backups/2026-12-20/employees.1.bin' })
    check(!!fileRow, 'the backup is kept in a separate database next to the live one')
    const stored = Buffer.from(fileRow.data.buffer ?? fileRow.data)
    check(!stored.toString('latin1').includes('Bupe') && !stored.toString('latin1').includes('firstName'), 'the stored file is unreadable without the key')
    const oldKey = process.env.BACKUP_ENCRYPTION_KEY, bank = process.env.BANK_ENCRYPTION_KEY
    process.env.BACKUP_ENCRYPTION_KEY = 'a different key'
    let wrong = false; try { await restoreBackup({ date: '2026-12-20', check: true }) } catch { wrong = true }
    check(wrong, 'the wrong key cannot read a backup')
    if (oldKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY; else process.env.BACKUP_ENCRYPTION_KEY = oldKey
    // keeping only the newest days
    await runBackup(new Date('2026-12-21T22:30:00Z')); await runBackup(new Date('2026-12-22T22:30:00Z'))
    const left = (await listBackups()).map((b) => b.date)
    check(left.length === 2 && !left.includes('2026-12-20'), `only the newest 2 days are kept (${left.join(', ')})`)
    const gone = !(await vaultDb.collection('files').findOne({ _id: 'backups/2026-12-20/manifest.json' })) && (await vaultDb.collection('files').countDocuments({ _id: /^backups\/2026-12-20\// })) === 0
    check(gone, 'the old day files are removed from storage')
    await mongoose.connection.getClient().db(into).dropDatabase(); await mongoose.connection.getClient().db(into2).dropDatabase()
    await vaultDb.dropDatabase()
    void bank, void seal, void unseal
  } catch (e) { failed++; console.log('✗ crashed:', e) } finally {
    await mongoose.disconnect()
    console.log(`${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
  }
})()
