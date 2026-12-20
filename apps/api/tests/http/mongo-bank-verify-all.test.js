// "Verify all" for bank details on the MongoDB API: a Payroll admin checks every unchecked bank detail at once, except the ones they entered themselves
// (the two-person rule), HR cannot, and a second run finds nothing left. One signup; the company is removed at the end.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-bank-verify-all.test.js
process.env.STORAGE_PROVIDER = 'memory'
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data }
}

;(async () => {
  const stamp = Date.now()
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const email = `bv${stamp}@example.com`, pass = 'Correct-horse-1'
    const su = await call('POST', '/auth/signup', null, { companyName: `Bank Verify ${stamp}`, fullName: 'Olga Owner', email, password: pass })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' })
    await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave'] })
    const me = (await call('GET', '/auth/me', owner)).data
    await call('PUT', `/employees/${me.employee.id}/access`, owner, { roles: ['hr_admin', 'system_admin', 'payroll_admin'] })
    owner = (await call('POST', '/auth/login', null, { email, password: pass })).data.accessToken
    const root = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const person = async (first) => (await call('POST', '/employees', owner, { firstName: first, lastName: 'Test', workEmail: `${first.toLowerCase()}${stamp}@example.com`, orgUnitId: root, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const [a, b, c, d] = [await person('Ann'), await person('Ben'), await person('Cara'), await person('Dev')]
    // a second Payroll admin (Dev) and an HR-only user (Cara)
    const login = async (id, who) => { const r = await call('PUT', `/employees/${id}/access`, owner, { roles: who, password: 'Second-horse-1', loginEnabled: true }); return r }
    await login(d, ['employee', 'payroll_admin']); await login(c, ['employee', 'hr_admin'])
    const tok = async (first) => { const r = await call('POST', '/auth/login', null, { email: `${first.toLowerCase()}${stamp}@example.com`, password: 'Second-horse-1' }); await call('POST', '/auth/change-password', r.data.accessToken, { currentPassword: 'Second-horse-1', newPassword: 'Third-horse-1' }); return (await call('POST', '/auth/login', null, { email: `${first.toLowerCase()}${stamp}@example.com`, password: 'Third-horse-1' })).data.accessToken }
    const dev = await tok('Dev'), hr = await tok('Cara')
    const bankName = (await db.collection('master_values').findOne({ tenantId, list: 'bank', active: true })).code
    // owner enters Ann and Ben; Dev enters Cara
    for (const id of [a, b]) check((await call('PATCH', `/employees/${id}/bank`, owner, { bankName, bankAccountNo: '1234567890' })).status === 200, 'owner enters bank details')
    const cBank = await call('PATCH', `/employees/${c}/bank`, owner, { bankName, bankAccountNo: '1234567891' })
    // make Dev the writer of Cara's details
    await db.collection('audit_logs').updateMany({ tenantId, entityId: c, action: 'BANK_DETAILS_UPDATED' }, { $set: { userId: (await db.collection('users').findOne({ tenantId, email: `dev${stamp}@example.com` }))._id } })
    check(cBank.status === 200, 'details for a third person entered')

    check((await call('POST', '/employees/bank/verify-all', hr)).status === 403, 'HR (not payroll) cannot verify all')
    const r1 = await call('POST', '/employees/bank/verify-all', owner)
    check(r1.status === 200 && r1.data.verified === 1 && r1.data.skippedOwn === 2, `owner verifies only what someone else entered (${JSON.stringify(r1.data)})`)
    const r2 = await call('POST', '/employees/bank/verify-all', dev)
    check(r2.status === 200 && r2.data.verified === 2 && r2.data.skippedOwn === 0, `the other Payroll admin verifies the rest (${JSON.stringify(r2.data)})`)
    const r3 = await call('POST', '/employees/bank/verify-all', owner)
    check(r3.data.verified === 0 && r3.data.skippedOwn === 0, 'a second run finds nothing left')
    const rows = await db.collection('employees').find({ _id: { $in: [a, b, c] } }).toArray()
    check(rows.every((e) => e.bankVerified === true && e.bankVerifiedBy), 'all three are marked verified, with who did it')
    check((await db.collection('audit_logs').countDocuments({ tenantId, action: 'BANK_DETAILS_VERIFIED', entityId: { $in: [a, b, c] } })) === 3, 'one audit row per person')
    const noBank = await db.collection('employees').findOne({ _id: d })
    check(!noBank.bankVerified, 'a person with no bank details is left alone')
  } finally {
    if (tenantId) for (const col of await db.listCollections().toArray()) await db.collection(col.name).deleteMany({ tenantId }).catch(() => {})
    await mongoose.disconnect()
  }
  console.log(`${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.log('ERR', e); process.exit(1) })
