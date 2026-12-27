// Rounded pay and the accounting export (MongoDB API): with "net pay only" (or "whole numbers") the net pay no longer equals gross minus deductions to the cent.
// The journal and the GL file must still balance, with the few cents shown as their own line on the salary expense account.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-rounding-journal.test.js
process.env.STORAGE_PROVIDER = 'memory'
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
const wait = (ms) => new Promise((r) => setTimeout(r, ms)) // the server remembers the rounding choice for up to 10 seconds
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text }
}
async function login(owner, id, email, roles) {
  const g = await call('PUT', `/employees/${id}/access`, owner, { roles, password: 'generate', loginEnabled: true })
  const l = await call('POST', '/auth/login', null, { email, password: g.data.temporaryPassword })
  return (await call('POST', '/auth/change-password', l.data.accessToken, { currentPassword: g.data.temporaryPassword, newPassword: 'Fresh-pass-77x' })).data.accessToken
}

;(async () => {
  const stamp = Date.now(), email = `rjn${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const su = await call('POST', '/auth/signup', null, { companyName: `Rounding ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' }); await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave'] })
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}; for (const n of ['Fiona', 'Gina', 'Ann', 'Bob', 'Chi']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Fiona', ['payroll_admin']], ['Gina', ['payroll_admin']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    const st = await call('POST', '/salary/structures/starter', tok.Fiona); const sid = st.data.id || st.data.structure?.id
    const go = async (emp, wage) => { const c = await call('POST', '/leave/contracts', tok.Fiona, { employeeId: ids[emp], ctcAnnual: wage * 12, wageMonthly: wage, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: sid }); for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, tok.Fiona, {}); return call('POST', `/leave/contracts/${c.data.id}/activate`, tok.Gina, {}) }
    for (const [n, w] of [['Ann', 9876.54], ['Bob', 12345.67], ['Chi', 8765.43]]) await go(n, w)
    const run = async (a, b) => { const id = (await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: a, payPeriodEnd: b })).data.id; await call('POST', `/payroll/cycles/${id}/lock-attendance`, tok.Fiona); await call('POST', `/payroll/cycles/${id}/run`, tok.Fiona); await call('POST', `/payroll/cycles/${id}/approve`, tok.Fiona); await call('POST', `/payroll/cycles/${id}/finance-approve`, tok.Gina); return id }
    const journal = (id) => call('GET', `/payroll/cycles/${id}/journal?format=json`, tok.Fiona)
    const sum = (j, k) => Math.round(j.lines.reduce((t, l) => t + l[k] * 100, 0)) / 100

    // ── net pay only
    await call('PATCH', '/company', owner, { payrollRounding: 'net' }); await wait(11000)
    const nov = await run('2026-11-01', '2026-11-30')
    const slips = await db.collection('payslips').find({ payrollCycleId: nov }).toArray()
    const off = slips.map((s) => Math.round((s.grossEarnings - s.totalDeductions + (s.reimbursements || 0) - s.netPay) * 100) / 100)
    check(slips.length === 3 && slips.every((s) => Number.isInteger(s.netPay)) && off.some((x) => x !== 0), `net pay is whole and differs from gross minus deductions by cents (${off.join(', ')})`)
    const jn = await journal(nov)
    check(jn.status === 200, `the journal is produced (${jn.status} ${jn.body?.message ?? ''})`)
    const J = jn.body.data || jn.body
    check(sum(J, 'debit') === sum(J, 'credit'), `the journal balances (${sum(J, 'debit')} / ${sum(J, 'credit')})`)
    const rl = J.lines.filter((l) => /Rounding of net pay/.test(l.description))
    check(rl.length === 1 && rl[0].accountKey === 'SALARY_EXPENSE' && Math.abs(rl[0].debit - rl[0].credit) <= 3, `one rounding line on the salary expense account (${JSON.stringify(rl.map((l) => [l.debit, l.credit]))})`)
    const net = J.lines.find((l) => l.accountKey === 'NET_PAYABLE')
    check(net && Math.abs(net.credit - slips.reduce((t, s) => t + s.netPay, 0)) < 0.005, 'the net pay owed is exactly what the payslips say, whole amounts')
    const gl = await call('GET', `/payroll/cycles/${nov}/gl-export`, tok.Fiona)
    check(gl.status === 200 && /Rounding of net pay/.test(gl.text), `the GL file is produced too (${gl.status})`)
    for (const fmt of ['csv', 'quickbooks', 'xero', 'xml', 'tally']) check((await call('GET', `/payroll/cycles/${nov}/journal?format=${fmt}`, tok.Fiona)).status === 200, `format ${fmt} is produced`)

    // ── whole numbers on every line
    await call('PATCH', '/company', owner, { payrollRounding: 'whole' }); await wait(11000)
    const dec = await run('2026-12-01', '2026-12-31')
    const jw = await journal(dec); const W = jw.body.data || jw.body
    check(jw.status === 200 && sum(W, 'debit') === sum(W, 'credit'), `whole-number rounding also balances (${jw.status} ${jw.body?.message ?? ''})`)

    // ── cents everywhere: nothing to round, no extra line
    await call('PATCH', '/company', owner, { payrollRounding: 'none' }); await wait(11000)
    const jan = await run('2027-01-01', '2027-01-31')
    const jc = await journal(jan); const C = jc.body.data || jc.body
    check(jc.status === 200 && sum(C, 'debit') === sum(C, 'credit') && !C.lines.some((l) => /Rounding/.test(l.description)), `with cents there is no rounding line and it balances (${jc.status} ${sum(C, 'debit')}/${sum(C, 'credit')} ${JSON.stringify(C.lines.filter((l) => /Rounding/.test(l.description)).map((l) => [l.debit, l.credit]))})`)

    // ── a real fault is still refused: change a payslip's net pay by 50 kwacha
    const slip = await db.collection('payslips').findOne({ payrollCycleId: jan })
    await db.collection('payslips').updateOne({ _id: slip._id }, { $set: { netPay: slip.netPay + 50 } })
    const bad = await journal(jan)
    check(bad.status === 409 && /does not balance/.test(bad.body.message), `a gap bigger than rounding is still refused (${bad.status})`)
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
