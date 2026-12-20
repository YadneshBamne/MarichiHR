// Reports and audit on the MongoDB API: spreadsheet-safe CSV, saved reports that belong to their maker, the audit of report runs, strict hiding of numbers
// in the audit log for people who may not see pay, a marker and parts for long exports, the hash chain (seal, verify, tamper, remove, 7-year retention),
// the audit of repeated failed sign-ins and lockouts. Needs the API with a stateful Redis (login counters).
//   API=http://localhost:4301 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-reports-audit.test.js
process.env.STORAGE_PROVIDER = 'memory'
const crypto = require('crypto')
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text, headers: res.headers }
}
async function login(owner, id, email, roles) {
  const g = await call('PUT', `/employees/${id}/access`, owner, { roles, password: 'generate', loginEnabled: true })
  if (!g.data) throw new Error(`access ${email}: ${g.status} ${g.text.slice(0, 120)}`)
  const l = await call('POST', '/auth/login', null, { email, password: g.data.temporaryPassword })
  return (await call('POST', '/auth/change-password', l.data.accessToken, { currentPassword: g.data.temporaryPassword, newPassword: 'Fresh-pass-77x' })).data.accessToken
}
const short = (r) => `${r.status} ${String(r.body?.message ?? '').slice(0, 110)}`

;(async () => {
  const stamp = Date.now(), email = `ra${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Reports Audit ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' })
    await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave', 'attendance'] })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}; for (const n of ['Hugo', 'Hana', 'Fiona', 'Mary', 'Gone', 'Carl']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Hugo', ['hr_admin']], ['Hana', ['hr_admin']], ['Fiona', ['payroll_admin']], ['Carl', ['compliance_officer']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    owner = (await call('POST', '/auth/login', null, { email, password: 'Correct-horse-1' })).data.accessToken
    const csvOf = async (path, t) => { const r = await fetch(API + path, { headers: { Authorization: `Bearer ${t}` } }); return { status: r.status, text: await r.text(), headers: r.headers } }

    // ── A. spreadsheet-safe CSV
    await db.collection('employees').updateOne({ _id: ids.Mary }, { $set: { firstName: '=HYPERLINK("http://evil.example","click")' } })
    const def = { name: 'People list', columns: ['name', 'work_email'], filters: { status: 'active' } }
    const saved = await call('POST', '/reports/builder/saved', tok.Hugo, def)
    check(saved.status === 201, `Hugo saves a report (${short(saved)})`)
    const ex = await csvOf(`/reports/builder/saved/${saved.data.id}/export`, tok.Hugo)
    check(ex.status === 200 && !/(^|,|\r\n)=HYPERLINK/.test(ex.text) && ex.text.includes(`'=HYPERLINK`), 'a name that is a formula is neutralised in the report CSV')
    const std = await csvOf('/reports/headcount/export', tok.Hugo)
    check(std.status === 200 && !/(^|,|\r\n)=HYPERLINK/.test(std.text), 'and in a standard report')
    // ── B. saved reports belong to their maker
    const hanaEdit = await call('PUT', `/reports/builder/saved/${saved.data.id}`, tok.Hana, { ...def, name: 'Hijacked' })
    check(hanaEdit.status === 403 && hanaEdit.body.code === 'NOT_YOUR_REPORT', `another HR admin cannot change it (${short(hanaEdit)})`)
    check((await call('DELETE', `/reports/builder/saved/${saved.data.id}`, tok.Hana)).status === 403, '... or remove it')
    const lst = (await call('GET', '/reports/builder/saved', tok.Hana)).data.find((r) => r.id === saved.data.id)
    check(lst && lst.mine === false && /Hugo/.test(lst.ownerName), 'she sees it, marked as not hers, with the owner named')
    check((await call('GET', `/reports/builder/saved/${saved.data.id}/run`, tok.Hana)).status === 200, 'she can run it')
    const cp = await call('POST', `/reports/builder/saved/${saved.data.id}/copy`, tok.Hana)
    check(cp.status === 201 && /^Copy of/.test(cp.data.name), 'and make her own copy')
    check((await call('PUT', `/reports/builder/saved/${cp.data.id}`, tok.Hana, { ...def, name: 'My version' })).status === 200, '... which she can change')
    check((await call('PUT', `/reports/builder/saved/${saved.data.id}`, tok.Hugo, { ...def, name: 'People list v2' })).status === 200, 'the owner still can')
    // ── C. runs are audited, without values
    await call('POST', '/reports/builder/preview', tok.Hugo, def)
    const runs = await db.collection('audit_logs').find({ tenantId, action: 'REPORT_RUN' }).toArray()
    check(runs.length >= 2 && runs.every((r) => Array.isArray(r.newValue.columns) && typeof r.newValue.rows === 'number'), `previews and runs are written to the audit log (${runs.length})`)
    check(!JSON.stringify(runs).includes('example.com'), '... with counts and column names, never the values')
    check(!!(await db.collection('audit_logs').findOne({ tenantId, action: 'REPORT_SAVED' })) && !!(await db.collection('audit_logs').findOne({ tenantId, action: 'REPORT_SAVED', 'newValue.copiedFrom': saved.data.id })), 'saving and copying are audited')
    // ── D. someone archived without an exit date is "exited"
    await db.collection('employees').updateOne({ _id: ids.Gone }, { $set: { active: false, employmentStatus: 'terminated' }, $unset: { exitDate: '' } })
    const gone = await call('POST', '/reports/builder/preview', tok.Hugo, { name: 'Leavers', columns: ['name'], filters: { status: 'exited' } })
    check(gone.data.rows.some((r) => /Gone/.test(r.name)), 'a person archived without an exit date shows under "people who left"')

    // ── E. audit log: every number hidden from non-pay viewers
    const userDoc = await db.collection('users').findOne({ tenantId, email: `hugo${stamp}@example.com` })
    await db.collection('audit_logs').insertOne({ _id: crypto.randomUUID(), tenantId, userId: userDoc._id, action: 'TEST_PAY_LOGGED', entityType: 'test', entityId: 'x1', newValue: { totalNet: 123456, rate: '41.5', count: 3, cases: 2, note: 'kept', components: { BASIC: 9000 } }, oldValue: null, createdAt: new Date() })
    const view = async (t) => (await call('GET', '/audit?action=TEST_PAY_LOGGED', t)).data.items[0].changes
    const val = (ch, f) => ch.find((c) => c.field === f)?.to
    const hr = await view(tok.Hugo), pay = await view(tok.Carl)
    check(val(hr, 'totalNet') === '••••' && val(hr, 'rate') === '••••' && JSON.stringify(val(hr, 'components')).includes('••••'), 'HR sees no totals, rates or components')
    check(val(hr, 'count') === 3 && val(hr, 'cases') === 2 && val(hr, 'note') === 'kept', '... but counts and plain text stay')
    check(val(pay, 'totalNet') === 123456 && val(pay, 'components').BASIC === 9000, 'a Compliance officer sees everything')
    // ── F. export: marker and parts; formula-safe
    await db.collection('users').updateOne({ _id: userDoc._id }, { $set: { fullName: '=cmd|"/c calc"!A1' } })
    const many = Array.from({ length: 5100 }, (_, i) => ({ _id: crypto.randomUUID(), tenantId, userId: null, action: 'BULK_TEST', entityType: 'bulk', entityId: String(i), newValue: { i }, oldValue: null, createdAt: new Date(Date.now() - i * 1000) }))
    await db.collection('audit_logs').insertMany(many)
    const p1 = await csvOf('/audit/export?action=BULK_TEST', owner)
    check(p1.headers.get('x-export-more') === 'true' && /NOT COMPLETE/.test(p1.text) && /part 2/.test(p1.text), 'a cut-off export says so inside the file and in the response')
    const p2 = await csvOf('/audit/export?action=BULK_TEST&part=2', owner)
    check(p2.headers.get('x-export-more') === 'false' && !/NOT COMPLETE/.test(p2.text) && p2.text.split('\r\n').length === 101, `part 2 holds the rest (${p2.text.split('\r\n').length - 1} lines) and is complete`)
    const fx = await csvOf('/audit/export?action=TEST_PAY_LOGGED', owner)
    check(!/(^|,|\r\n)=cmd/.test(fx.text) && fx.text.includes(`'=cmd`), 'a name that is a formula is neutralised in the audit CSV')
    await db.collection('audit_logs').deleteMany({ tenantId, action: 'BULK_TEST' })

    // ── G. hash chain
    const old = crypto.randomUUID()
    await db.collection('audit_logs').insertOne({ _id: old, tenantId, userId: null, action: 'VERY_OLD', entityType: 'test', entityId: 'old', newValue: { a: 1 }, oldValue: null, createdAt: new Date(Date.now() - 8 * 365 * 86400000) })
    const seal = await call('POST', '/system/jobs/audit-seal/run', owner)
    check(seal.status === 200, `the seal job runs (${short(seal)})`)
    let v = (await call('GET', '/audit/verify', owner)).data
    check(v.supported && v.intact === true && v.sealed > 5 && v.pending === 0, `the log is intact (${JSON.stringify({ intact: v.intact, sealed: v.sealed, pending: v.pending })})`)
    check(!(await db.collection('audit_logs').findOne({ _id: old })), 'an entry older than 7 years is removed by the same job')
    v = (await call('GET', '/audit/verify', owner)).data
    check(v.intact === true, '... and the chain still checks out from its new starting point')
    const target = await db.collection('audit_logs').findOne({ tenantId, 'seal.n': { $exists: true }, action: 'REPORT_SAVED' })
    await db.collection('audit_logs').updateOne({ _id: target._id }, { $set: { action: 'SOMETHING_ELSE' } })
    v = (await call('GET', '/audit/verify', owner)).data
    check(v.intact === false && v.problems.some((p) => /changed/.test(p.why)), `an edited entry is caught (${JSON.stringify(v.problems?.[0])})`)
    await db.collection('audit_logs').updateOne({ _id: target._id }, { $set: { action: 'REPORT_SAVED' } })
    check((await call('GET', '/audit/verify', owner)).data.intact === true, 'put back, it is intact again')
    const victim = await db.collection('audit_logs').findOne({ tenantId, 'seal.n': { $exists: true } }, { sort: { 'seal.n': -1 }, skip: 3 })
    await db.collection('audit_logs').deleteOne({ _id: victim._id })
    v = (await call('GET', '/audit/verify', owner)).data
    check(v.intact === false && v.problems.some((p) => /missing/.test(p.why)), `a removed entry is caught (${JSON.stringify(v.problems?.[0])})`)
    check((await call('GET', '/audit/verify', tok.Hugo)).status === 200, 'HR can run the check too')

    // ── H. failed sign-ins are audited
    const lone = `lone${stamp}@example.com`
    await call('POST', '/auth/signup', null, { companyName: `Lone ${stamp}`, fullName: 'Lone One', email: lone, password: 'Correct-horse-1' })
    const loneTenant = (await db.collection('tenants').findOne({ name: `Lone ${stamp}` }))._id
    for (let i = 0; i < 10; i++) await call('POST', '/auth/login', null, { email: lone, password: 'Wrong-pass-123' })
    check(!!(await db.collection('audit_logs').findOne({ tenantId: loneTenant, action: 'LOGIN_FAILED_REPEATED' })), 'the 5th failed sign-in is recorded')
    check(!!(await db.collection('audit_logs').findOne({ tenantId: loneTenant, action: 'ACCOUNT_LOCKED' })), 'and so is the lock')
    check(!JSON.stringify(await db.collection('audit_logs').find({ tenantId: loneTenant }).toArray()).includes('Wrong-pass'), 'never the password tried')
    for (const c of await db.listCollections().toArray()) if (!['statutory_tables', 'salary_rule_categories', 'tenants'].includes(c.name)) await db.collection(c.name).deleteMany({ tenantId: loneTenant })
    await db.collection('tenants').deleteOne({ _id: loneTenant })
  } catch (e) { failed++; console.log('✗ crashed:', e) } finally {
    if (tenantId) {
      const users = await db.collection('users').find({ tenantId }).project({ _id: 1 }).toArray()
      await db.collection('refresh_tokens').deleteMany({ userId: { $in: users.map((u) => u._id) } })
      for (const c of await db.listCollections().toArray()) if (!['statutory_tables', 'salary_rule_categories', 'tenants'].includes(c.name)) await db.collection(c.name).deleteMany({ tenantId })
      await db.collection('audit_chain').deleteOne({ _id: tenantId })
      await db.collection('tenants').deleteOne({ _id: tenantId })
    }
    await mongoose.disconnect()
    console.log(`${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
  }
})()
