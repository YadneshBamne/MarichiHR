// Tax returns on the MongoDB API: each monthly return shows when it is due and whether it is late, the daily reminder goes to Payroll and
// Compliance once per stage and stops when the return is recorded as filed, and the payroll checklist says when a rate is not confirmed yet.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-tax-due.test.js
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
async function login(owner, id, email, roles) {
  const g = await call('PUT', `/employees/${id}/access`, owner, { roles, password: 'generate', loginEnabled: true })
  const l = await call('POST', '/auth/login', null, { email, password: g.data.temporaryPassword })
  return (await call('POST', '/auth/change-password', l.data.accessToken, { currentPassword: g.data.temporaryPassword, newPassword: 'Fresh-pass-77x' })).data.accessToken
}
;(async () => {
  const stamp = Date.now()
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const { statutoryDue, dueOn } = require('../../dist/modules/tax/statutory/statutory-due')
    const su = await call('POST', '/auth/signup', null, { companyName: `Tax Due ${stamp}`, fullName: 'Hana Owner', email: `td${stamp}@example.com`, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const [aid, fid, gid] = [await mk('Ann'), await mk('Fiona'), await mk('Gina')]
    const fiona = await login(owner, fid, `fiona${stamp}@example.com`, ['payroll_admin']), gina = await login(owner, gid, `gina${stamp}@example.com`, ['payroll_admin'])
    const st = await call('POST', '/salary/structures/starter', fiona); const sid = st.data.id || st.data.structure?.id
    const c = await call('POST', '/leave/contracts', fiona, { employeeId: aid, ctcAnnual: 120000, wageMonthly: 10000, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: sid })
    for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, fiona, {})
    await call('POST', `/leave/contracts/${c.data.id}/activate`, gina, {})
    const cid = (await call('POST', '/payroll/cycles', fiona, { payPeriodStart: '2026-09-01', payPeriodEnd: '2026-09-30' })).data.id
    // the checklist before the run: an unconfirmed rate is named, and does not stop the run
    const pre = (await call('GET', `/payroll/cycles/${cid}/precheck`, fiona)).data
    const rates = pre.items.find((i) => i.key === 'rates')
    check(rates && rates.status === 'info' && rates.count >= 0, `the checklist has a rates line (${rates?.status}, ${rates?.count})`)
    const dec = await call('POST', '/payroll/cycles', fiona, { payPeriodStart: '2026-12-01', payPeriodEnd: '2026-12-31' })
    const preDec = (await call('GET', `/payroll/cycles/${dec.data.id}/precheck`, fiona)).data
    const rDec = preDec.items.find((i) => i.key === 'rates')
    check(rDec && rDec.status === 'info' && rDec.count >= 1 && /NAPSA/i.test(rDec.summary) && /not been confirmed/.test(rDec.summary), `December names the unconfirmed NAPSA rate (${rDec?.summary?.slice(0, 90)})`)
    check(preDec.ready === preDec.items.every((i) => i.status !== 'check'), 'an unconfirmed rate is information only, it does not block the run')
    await call('POST', `/payroll/cycles/${cid}/lock-attendance`, fiona); await call('POST', `/payroll/cycles/${cid}/run`, fiona)
    await call('POST', `/payroll/cycles/${cid}/approve`, fiona); await call('POST', `/payroll/cycles/${cid}/finance-approve`, gina)
    check((await call('POST', `/payroll/cycles/${cid}/disburse`, gina)).data?.status === 'disbursed', 'the September run is finalised')

    // due dates
    const list = (await call('GET', `/tax/statutory?cycleId=${cid}`, fiona)).data
    check(list.length === 3 && list.every((b) => b.due === '2026-10-10'), `three Zambian returns, each due 10 October (${list.map((b) => b.due)})`)
    check(list.every((b) => b.daysLeft < 0), 'they are late today, so the screen can say so')
    check(dueOn('2026-12-31', 'napsa_zm').toISOString().slice(0, 10) === '2027-01-10', 'a December return is due 10 January')

    // the daily reminder
    const notices = async (token) => (await call('GET', '/notifications?limit=100', token)).data.items.filter((n) => n.type === 'tax.filing_due')
    const first = await statutoryDue(tenantId)
    await new Promise((r) => setTimeout(r, 1500))
    check(first === 3, `the job reminds about the three late returns (${first})`)
    const f1 = await notices(fiona), g1 = await notices(gina)
    check(f1.length === 3 && g1.length === 3 && /late/.test(f1[0].title) && /penalt/.test(f1[0].body), `both Payroll admins get three notices, in plain words (${f1.length}, ${f1[0]?.title})`)
    await statutoryDue(tenantId); await new Promise((r) => setTimeout(r, 1000))
    check((await notices(fiona)).length === 3, 'running the job again the same day sends nothing new')
    check((await call('POST', '/tax/statutory/napsa_zm/filed', fiona, { cycleId: cid, reference: 'NAPSA-REF-1' })).status < 300, 'Payroll records the NAPSA return as filed')
    const after = (await call('GET', `/tax/statutory?cycleId=${cid}`, fiona)).data
    check(after.find((b) => b.key === 'napsa_zm').filed?.reference === 'NAPSA-REF-1', 'the list shows it as filed')
    // a filed return gets no more reminders: simulate "a week later" by clearing the one-time notices of that stage
    await db.collection('notifications').deleteMany({ tenantId, type: 'tax.filing_due' })
    await statutoryDue(tenantId); await new Promise((r) => setTimeout(r, 1200))
    const f2 = await notices(fiona)
    check(f2.length === 2 && !f2.some((n) => /NAPSA/.test(n.title)), `after filing, only the two other returns are chased (${f2.length})`)
    check((await notices(await call('POST', '/auth/login', null, { email: `td${stamp}@example.com`, password: 'Correct-horse-1' }).then((r) => r.data.accessToken))).length === 0, 'people without a Payroll or Compliance role are not chased')
  } catch (e) { failed++; console.log('✗ crashed:', e) } finally {
    if (tenantId) {
      const users = await db.collection('users').find({ tenantId }).project({ _id: 1 }).toArray()
      await db.collection('refresh_tokens').deleteMany({ userId: { $in: users.map((u) => u._id) } })
      for (const c of await db.listCollections().toArray()) if (!['statutory_tables', 'salary_rule_categories', 'tenants'].includes(c.name)) await db.collection(c.name).deleteMany({ tenantId })
      await db.collection('tenants').deleteOne({ _id: tenantId })
    }
    await mongoose.disconnect()
    console.log(`${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
  }
})()
