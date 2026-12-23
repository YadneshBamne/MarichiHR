// Rounding of net pay only, and how people are paid (bank, mobile money, cash) on the MongoDB API. One signup; the company is removed at the end.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-momo.test.js
process.env.STORAGE_PROVIDER = 'memory'
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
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
const short = (r) => `${r.status} ${String(r.body?.message ?? '').slice(0, 110)}`

;(async () => {
  const stamp = Date.now(), email = `mmo${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const su = await call('POST', '/auth/signup', null, { companyName: `Momo ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' }); await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave'] })
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}; for (const n of ['Fiona', 'Gina', 'Hugo', 'Ann', 'Bob', 'Chi', 'Dee']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Fiona', ['payroll_admin']], ['Gina', ['payroll_admin']], ['Hugo', ['hr_admin']], ['Ann', ['employee']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    owner = (await call('POST', '/auth/login', null, { email, password: 'Correct-horse-1' })).data.accessToken
    const st = await call('POST', '/salary/structures/starter', tok.Fiona); const sid = st.data.id || st.data.structure?.id
    const go = async (emp, wage) => { const c = await call('POST', '/leave/contracts', tok.Fiona, { employeeId: ids[emp], ctcAnnual: wage * 12, wageMonthly: wage, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: sid }); for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, tok.Fiona, {}); return call('POST', `/leave/contracts/${c.data.id}/activate`, tok.Gina, {}) }
    for (const [n, w] of [['Ann', 9876.54], ['Bob', 12345.67], ['Chi', 8765.43], ['Dee', 7654.32]]) await go(n, w)

    // ── A. rounding choices
    check((await call('PATCH', '/company', owner, { payrollRounding: 'net' })).status === 200, 'the net-pay-only rounding can be chosen')
    check((await call('GET', '/company', owner)).data.payrollRounding === 'net', '... and is remembered')
    check((await call('PATCH', '/company', owner, { payrollRounding: 'banana' })).status === 400, 'an unknown choice is refused')

    // ── B. payment methods
    const ann = ids.Ann, bob = ids.Bob, dee = ids.Dee
    const noNet = await call('PATCH', `/employees/${ann}/payment`, tok.Hugo, { method: 'mobile_money', number: '0971234567' })
    check(noNet.status === 400, `mobile money needs a network (${short(noNet)})`)
    const badNum = await call('PATCH', `/employees/${ann}/payment`, tok.Hugo, { method: 'mobile_money', network: 'mtn', number: '12ab' })
    check(badNum.status === 400, `a bad number is refused (${short(badNum)})`)
    check((await call('PATCH', `/employees/${ann}/payment`, tok.Ann, { method: 'mobile_money', network: 'mtn', number: '0971234567' })).status === 403, 'an employee cannot change how they are paid')
    const set = await call('PATCH', `/employees/${ann}/payment`, tok.Hugo, { method: 'mobile_money', network: 'mtn', number: '097 123 4567' })
    check(set.status === 200 && set.data.last4 === '4567', `HR sets Ann to mobile money (${short(set)})`)
    check((await call('PATCH', `/employees/${bob}/payment`, tok.Hugo, { method: 'cash' })).status === 200, 'Bob is paid in cash')
    check((await call('PATCH', `/employees/${dee}/payment`, tok.Hugo, { method: 'mobile_money', network: 'airtel', number: '0961111222' })).status === 200, 'Dee is on mobile money too')
    const profile = await call('GET', `/employees/${ann}`, tok.Fiona)
    const pe = profile.data.employee ?? profile.data
    check(pe.payMethod === 'mobile_money' && pe.momoLast4 === '4567' && pe.momoVerified === false && !('momoNumber' in pe), 'the profile shows network, last four and unchecked, never the number')
    const rawAnn = await db.collection('employees').findOne({ _id: ann })
    check(rawAnn.momoNumber && !String(rawAnn.momoNumber).includes('971234567'), 'the number is stored encrypted')
    // second-person check
    check((await call('POST', `/employees/${ann}/payment/verify`, tok.Fiona, {})).status === 200, 'a Payroll admin checks Ann\'s number (HR entered it)')
    check((await call('PATCH', `/employees/${dee}/payment`, tok.Fiona, { method: 'cash' })).status === 403, 'a Payroll admin does not enter payment details (HR does, like bank details)')
    await call('PATCH', `/employees/${dee}/payment`, owner, { method: 'mobile_money', network: 'airtel', number: '0961111333' })
    check((await call('POST', `/employees/${dee}/payment/verify`, tok.Gina, {})).status === 200, 'a Payroll admin checks it')
    check((await call('POST', `/employees/${bob}/payment/verify`, tok.Gina, {})).status === 400, 'cash has nothing to check')
    const sum = await call('GET', '/employees/payment/summary', tok.Fiona)
    check(sum.status === 200 && sum.data.mobileMoney === 2 && sum.data.cash === 1, `the summary counts the methods (${short(sum)})`)
    check((await call('GET', '/employees/payment/summary', tok.Hugo)).status === 403, 'HR does not see the payment summary')

    // ── C. a run: net-only rounding, and the files
    const cid = (await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' })).data.id
    await call('POST', `/payroll/cycles/${cid}/lock-attendance`, tok.Fiona); await call('POST', `/payroll/cycles/${cid}/run`, tok.Fiona)
    const slips = await db.collection('payslips').find({ payrollCycleId: cid }).toArray()
    check(slips.length === 4 && slips.every((s) => Number.isInteger(s.netPay)), `every net pay is a whole number (${slips.map((s) => s.netPay).join(', ')})`)
    check(slips.some((s) => (s.lines || []).some((l) => !Number.isInteger(l.amount))), 'but the lines keep their cents')
    const pre = await call('GET', `/payroll/cycles/${cid}/precheck`, tok.Fiona)
    const keys = (pre.data.items || []).map((i) => i.key)
    check(keys.includes('momo') && keys.includes('momo_verified'), 'the checklist has mobile money items')
    const bankItem = (pre.data.items || []).find((i) => i.key === 'bank')
    check(bankItem && !/Bob|Ann|Dee/.test(JSON.stringify(bankItem.people ?? [])), 'cash and mobile money people are not listed as missing bank details')
    check((await call('POST', `/payroll/cycles/${cid}/approve`, tok.Fiona)).status === 200 && (await call('POST', `/payroll/cycles/${cid}/finance-approve`, tok.Gina)).status === 200, 'both approvals')
    const prev = await call('GET', `/payroll/cycles/${cid}/bank-file/preview`, tok.Fiona)
    check(prev.status === 200 && prev.data.mobileMoney.count === 2 && prev.data.cash.count === 1, `the preview counts mobile money and cash (${short(prev)})`)
    check(!JSON.stringify(prev.data).includes('0971234567') && !JSON.stringify(prev.data).includes('0961111333'), 'the preview never shows a full number')
    const momoCsv = await call('GET', `/payroll/cycles/${cid}/mobile-money-list`, tok.Fiona)
    check(momoCsv.status === 200 && /MTN MoMo/.test(momoCsv.text) && /Airtel Money/.test(momoCsv.text) && /0971234567/.test(momoCsv.text) && !/Bob/.test(momoCsv.text), `the list carries the two mobile money people (${short(momoCsv)})`)
    const netAnn = slips.find((s) => s.employeeId === ann).netPay
    check(momoCsv.text.includes(`${netAnn}.00`), 'the amount is the whole-number net pay')
    const bank = await call('GET', `/payroll/cycles/${cid}/bank-file`, tok.Fiona)
    check(bank.status === 409 && /Chi/.test(bank.body.message) && !/Bob|Ann|Dee/.test(bank.body.message), `the bank file leaves out only people paid by bank with no details (${short(bank)})`)
    // Dee's number changes: unchecked again, so the list leaves her out
    await call('PATCH', `/employees/${dee}/payment`, tok.Hugo, { method: 'mobile_money', network: 'airtel', number: '0961111444' })
    const strict = await call('GET', `/payroll/cycles/${cid}/mobile-money-list`, tok.Fiona)
    check(strict.status === 409 && /Dee/.test(strict.body.message), 'a changed number must be checked again before it is listed')
    const partial = await call('GET', `/payroll/cycles/${cid}/mobile-money-list?allowPartial=true`, tok.Fiona)
    check(partial.status === 200 && !/Dee/.test(partial.text) && /Ann/.test(partial.text), 'a partial list leaves her out')
    check((await call('GET', `/payroll/cycles/${cid}/mobile-money-list`, tok.Hugo)).status === 403, 'HR cannot make the list')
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
