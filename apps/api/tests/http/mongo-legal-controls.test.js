// The safety controls around pay and expenses on the MongoDB API: alerts when bank details change, a shared-account check, missing statutory
// numbers, a company switch that stops Finalise when someone would miss the bank file, the amount-paid check, the claim age limit, and the
// notices people get about their claims. One signup; the company is removed at the end.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-legal-controls.test.js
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
const iso = (d) => d.toISOString().slice(0, 10)
const daysAgo = (n) => new Date(Date.now() - n * 86400000)
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 150)}`

;(async () => {
  const stamp = Date.now(), email = `lc${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const { encryptField } = require('../../dist/shared/utils/crypto')
    const su = await call('POST', '/auth/signup', null, { companyName: `Legal Controls ${stamp}`, fullName: 'Hana Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' })
    await call('PUT', '/company/modules', owner, { modules: ['payroll', 'expenses'] })
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'Test', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}; for (const n of ['Ann', 'Ben', 'Cara', 'Mia', 'Fiona', 'Gina']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Ann', ['employee']], ['Ben', ['employee']], ['Cara', ['employee']], ['Mia', ['manager']], ['Fiona', ['payroll_admin']], ['Gina', ['payroll_admin']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    for (const n of ['Ann', 'Ben', 'Cara']) await db.collection('employees').updateOne({ _id: ids[n] }, { $set: { managerId: ids.Mia } })
    const st = await call('POST', '/salary/structures/starter', tok.Fiona); const sid = st.data.id || st.data.structure?.id
    for (const n of ['Ann', 'Ben', 'Cara']) {
      const c = await call('POST', '/leave/contracts', tok.Fiona, { employeeId: ids[n], ctcAnnual: 120000, wageMonthly: 10000, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: sid })
      for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, tok.Fiona, {})
      await call('POST', `/leave/contracts/${c.data.id}/activate`, tok.Gina, {}) // a second Payroll admin activates
    }
    const bankName = (await db.collection('master_values').findOne({ tenantId, list: 'bank', active: true })).code
    const notices = async (who) => (await call('GET', '/notifications?limit=50', tok[who])).data.items

    // ── 1. bank details changed: the person and the Payroll admins are told
    check((await call('PATCH', `/employees/${ids.Ann}/bank`, owner, { bankName, bankAccountNo: '1111222233' })).status === 200, 'owner enters Ann')
    check((await call('PATCH', `/employees/${ids.Ben}/bank`, owner, { bankName, bankAccountNo: '1111222233' })).status === 200, 'owner enters Ben (the same number as Ann, on purpose)')
    await new Promise((r) => setTimeout(r, 1200))
    const annN = await notices('Ann')
    check(annN.some((n) => n.type === 'payroll.bank_changed' && /bank details were changed/i.test(n.title)), "Ann is told her bank details were changed")
    const finN = await notices('Fiona')
    check(finN.some((n) => n.type === 'payroll.bank_changed' && /Ann Test/.test(n.title)), 'the Payroll admins are told too')
    for (const n of ['Ann', 'Ben']) await call('POST', `/employees/${ids[n]}/bank/verify`, tok.Fiona, { checkedAgainst: 'bank_letter' })

    // ── 2. the checklist: changed details, shared account, missing numbers
    const cyc = await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' })
    const cid = cyc.data.id
    let pre = (await call('GET', `/payroll/cycles/${cid}/precheck`, tok.Fiona)).data
    const item = (k) => pre.items.find((i) => i.key === k)
    check(item('bank_changed')?.count === 2 && /Changed 20/.test(item('bank_changed').people[0].detail), `the checklist lists the two people whose bank details just changed (${item('bank_changed')?.count})`)
    check(item('bank_shared')?.count === 2 && /Same account as/.test(item('bank_shared').people[0].detail), `it flags Ann and Ben sharing one account (${item('bank_shared')?.count})`)
    check(item('ids')?.count === 3, `it flags the three people with no NRC or NAPSA number (${item('ids')?.count})`)
    check(item('employer')?.count === 3 && item('employer').fix?.path === '/settings/payroll', 'it asks for the three company numbers and links to Settings, Payroll')
    check((await call('PUT', '/tax/statutory/employer-numbers', tok.Ann, { tpin: '1' })).status === 403, 'an employee cannot change the company numbers')
    await call('PUT', '/tax/statutory/employer-numbers', tok.Fiona, { tpin: '1002003004', napsa: 'N-123', nhima: 'H-456' })
    pre = (await call('GET', `/payroll/cycles/${cid}/precheck`, tok.Fiona)).data
    check(item('employer')?.count === 0, 'once the company numbers are saved the reminder goes away')
    await call('PATCH', `/employees/${ids.Ben}/bank`, owner, { bankName, bankAccountNo: '4444555566' }); await call('POST', `/employees/${ids.Ben}/bank/verify`, tok.Fiona, { checkedAgainst: 'statement' })
    pre = (await call('GET', `/payroll/cycles/${cid}/precheck`, tok.Fiona)).data
    check(item('bank_shared')?.count === 0, 'after Ben gets his own account the shared-account warning goes')

    // ── 3. the switch that stops Finalise (Cara has no bank details)
    check((await call('PUT', '/payroll/settings', tok.Ann, { blockFinalise: true })).status === 403, 'an employee cannot change the switch')
    await call('POST', `/payroll/cycles/${cid}/lock-attendance`, tok.Fiona); await call('POST', `/payroll/cycles/${cid}/run`, tok.Fiona)
    await call('POST', `/payroll/cycles/${cid}/approve`, tok.Fiona); await call('POST', `/payroll/cycles/${cid}/finance-approve`, tok.Gina)
    const on = await call('PUT', '/payroll/settings', tok.Fiona, { blockFinalise: true })
    check(on.status === 200 && on.data.blockFinalise === true, 'a Payroll admin switches it on')
    const blocked = await call('POST', `/payroll/cycles/${cid}/disburse`, tok.Gina)
    check(blocked.status === 409 && /Cara Test/.test(blocked.body.message) && /no bank details/i.test(blocked.body.message), `Finalise is refused and names Cara (${short(blocked).slice(0, 140)})`)
    await call('PUT', '/payroll/settings', tok.Fiona, { blockFinalise: false })
    check((await call('POST', `/payroll/cycles/${cid}/disburse`, tok.Gina)).data?.status === 'disbursed', 'with the switch off, the same run can be finalised')

    // ── 4. the amount paid is compared with the run total
    const cyc1 = (await call('GET', `/payroll/cycles/${cid}`, tok.Fiona)).data
    const net = cyc1.totals.net
    const paid = await call('POST', `/payroll/cycles/${cid}/mark-paid`, tok.Fiona, { date: iso(new Date()), amount: Math.round((net - 10) * 100) / 100 })
    check(paid.status === 200 && paid.data.matches === false && Math.abs(paid.data.difference + 10) < 0.01 && paid.data.expected === net, `paying 10 less is reported as a difference of -10 (${short(paid).slice(0, 120)})`)
    check((await call('GET', `/payroll/cycles/${cid}`, tok.Fiona)).data.paidAmount === Math.round((net - 10) * 100) / 100, 'the amount paid is kept on the run so the screen can show it')

    // ── 5. how old a claim may be
    const cats = (await call('GET', '/expenses/categories', tok.Ann)).data
    const travel = cats.find((c) => c.code === 'TRAVEL') ?? cats[0]
    const claim = (who, daysOld, o = {}) => call('POST', '/expenses/claims', tok[who], { claimType: 'actual', categoryId: travel.id, expenseDate: iso(daysAgo(daysOld)), description: 'Age test ' + daysOld, expenseCurrency: 'ZMW', expenseAmount: 20, receiptNumber: 'AGE-' + daysOld + '-' + stamp, ...o })
    check((await call('GET', '/expenses/config/policy', tok.Fiona)).data.maxAgeDays === 90, 'the default is 90 days')
    check((await call('GET', '/expenses/config/policy', tok.Ann)).status === 403, 'an employee cannot see or change the rule')
    const old = await claim('Ann', 120)
    check(old.status === 400 && /within 90 days/.test(old.body.message), `a 120-day-old claim is refused in plain words (${short(old).slice(0, 130)})`)
    check((await claim('Ann', 60)).status === 201, 'a 60-day-old claim is accepted')
    check((await call('PUT', '/expenses/config/policy', tok.Fiona, { maxAgeDays: 30 })).status === 200, 'finance changes the limit to 30 days')
    check((await claim('Ann', 45)).status === 400, '... and a 45-day-old claim is now refused')
    check((await call('PUT', '/expenses/config/policy', tok.Fiona, { maxAgeDays: 0 })).status === 200 && (await claim('Ann', 120)).status === 201, 'with 0 there is no limit')
    check((await call('PUT', '/expenses/config/policy', tok.Fiona, { maxAgeDays: -5 })).status === 400, 'a negative number is refused')

    // ── 6. people are told what happens to their claims
    const c1 = (await claim('Ben', 2, { receiptNumber: 'BEN-A' })).data.id, c2 = (await claim('Ben', 3, { receiptNumber: 'BEN-B' })).data.id
    await call('POST', `/expenses/claims/${c1}/approve`, tok.Mia, {}); await call('POST', `/expenses/claims/${c1}/finance-approve`, tok.Gina, {})
    await call('POST', `/expenses/claims/${c2}/reject`, tok.Mia, { reason: 'Not a business cost' })
    await new Promise((r) => setTimeout(r, 1200))
    const benN = await notices('Ben')
    check(benN.some((n) => n.type === 'expense.approved' && /next payroll/.test(n.body)), 'Ben is told his claim is approved and will be paid in the next payroll')
    check(benN.some((n) => n.type === 'expense.rejected' && /Not a business cost/.test(n.body)), 'and told why the other was refused')
    const cyc2 = await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: '2026-12-01', payPeriodEnd: '2026-12-31' })
    await call('POST', `/payroll/cycles/${cyc2.data.id}/lock-attendance`, tok.Fiona); await call('POST', `/payroll/cycles/${cyc2.data.id}/run`, tok.Fiona)
    await call('POST', `/payroll/cycles/${cyc2.data.id}/approve`, tok.Fiona); await call('POST', `/payroll/cycles/${cyc2.data.id}/finance-approve`, tok.Gina)
    check((await call('POST', `/payroll/cycles/${cyc2.data.id}/disburse`, tok.Gina)).data?.status === 'disbursed', 'the next payroll is finalised')
    await new Promise((r) => setTimeout(r, 1500))
    check((await notices('Ben')).some((n) => n.type === 'expense.paid' && /in your pay/.test(n.title)), 'Ben is told when his claim went into his pay')
    // and the second run no longer says the bank details just changed
    const pre2 = (await call('GET', `/payroll/cycles/${cyc2.data.id}/precheck`, tok.Fiona)).data
    check(pre2.items.find((i) => i.key === 'bank_changed')?.count === 0, 'the next month does not repeat "bank details changed"')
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
