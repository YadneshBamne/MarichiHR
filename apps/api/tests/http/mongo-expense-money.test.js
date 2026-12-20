// Expenses, money end to end on the MongoDB API: the numbers a claim may carry, who may approve what, and that approved claims are paid through
// payroll exactly once (payslip line, claim marked paid, bank file), including the awkward people: no contract, unverified bank details, foreign currency.
// "FINDING" lines are gaps worth a decision; they do not fail the run. One signup; the company is removed at the end.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-expense-money.test.js
process.env.STORAGE_PROVIDER = 'memory'
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
const finding = (msg) => console.log('FINDING:', msg)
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
  const stamp = Date.now(), email = `em${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const { encryptField, decryptField } = require('../../dist/shared/utils/crypto')
    const su = await call('POST', '/auth/signup', null, { companyName: `Expense Money ${stamp}`, fullName: 'Hana Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' })
    await call('PUT', '/company/modules', owner, { modules: ['payroll', 'expenses'] })
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'Test', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}
    for (const n of ['Ann', 'Ben', 'Cara', 'Mia', 'Fiona', 'Gina', 'Zed']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Ann', ['employee']], ['Ben', ['employee']], ['Cara', ['employee']], ['Mia', ['manager']], ['Fiona', ['payroll_admin']], ['Gina', ['payroll_admin']], ['Zed', ['employee']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    for (const n of ['Ann', 'Ben', 'Cara']) await db.collection('employees').updateOne({ _id: ids[n] }, { $set: { managerId: ids.Mia } })
    // bank details written directly: Ann verified, Ben not verified, Cara none
    await db.collection('employees').updateOne({ _id: ids.Ann }, { $set: { bankName: 'Zanaco', bankAccountNo: encryptField('1111222233'), bankVerified: true } })
    await db.collection('employees').updateOne({ _id: ids.Ben }, { $set: { bankName: 'Zanaco', bankAccountNo: encryptField('4444555566'), bankVerified: false } })
    const st = await call('POST', '/salary/structures/starter', tok.Fiona)
    const structureId = st.data.id || st.data.structure?.id
    for (const n of ['Ann', 'Ben']) { // Cara has no contract on purpose
      const c = await call('POST', '/leave/contracts', tok.Fiona, { employeeId: ids[n], ctcAnnual: 120000, wageMonthly: 10000, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: structureId })
      for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, tok.Fiona, {})
      await call('POST', `/leave/contracts/${c.data.id}/activate`, tok.Gina, {}) // a second Payroll admin activates
    }
    const cats = (await call('GET', '/expenses/categories', tok.Ann)).data
    const travel = cats.find((c) => c.code === 'TRAVEL') ?? cats[0]
    await call('POST', '/expenses/config/fx-rates', tok.Fiona, { fromCurrency: 'USD', toCurrency: 'ZMW', rate: 25, effectiveFrom: '2025-01-01' })
    await call('POST', '/expenses/config/per-diem-rates', tok.Fiona, { countryCode: 'ZM', ratePerDay: 400, currency: 'ZMW', effectiveFrom: '2025-01-01' })
    let rn = 0
    const claim = (who, o) => call('POST', '/expenses/claims', tok[who], { claimType: 'actual', categoryId: travel.id, expenseDate: iso(daysAgo(2)), description: 'Test', expenseCurrency: 'ZMW', expenseAmount: 100, receiptNumber: 'AUTO-' + ++rn, ...o })

    // ── A. the numbers a claim may carry
    for (const [label, o] of [['zero', { expenseAmount: 0 }], ['negative', { expenseAmount: -50 }], ['more than a billion', { expenseAmount: 2e9 }], ['text', { expenseAmount: '100' }], ['lower-case currency', { expenseCurrency: 'zmw' }], ['a currency with no exchange rate', { expenseCurrency: 'EUR' }], ['a date in the future', { expenseDate: iso(new Date(Date.now() + 5 * 86400000)) }], ['an empty description', { description: '  ' }], ['an extra field (status)', { status: 'finance_approved' }], ['an extra field (homeAmount)', { homeAmount: 99999 }]]) {
      const r = await claim('Ann', o)
      check(r.status === 400, `a claim with ${label} is refused with a 400 (${short(r)})`)
    }
    const odd = await claim('Ann', { expenseAmount: 10.005, description: 'rounding' })
    check(odd.status === 201 && Number.isFinite(odd.data.homeAmount) && Math.abs(odd.data.homeAmount * 100 - Math.round(odd.data.homeAmount * 100)) < 1e-6, `a part-cent amount is rounded to whole cents (${odd.data?.homeAmount})`)
    const usd = await claim('Ann', { expenseCurrency: 'USD', expenseAmount: 20, description: 'Online course' })
    check(usd.status === 201 && usd.data.homeAmount === 500 && usd.data.fxRate === 25, `a USD claim is converted at the company rate (${short(usd)})`)
    check((await call('POST', '/expenses/claims', tok.Ann, { claimType: 'per_diem', categoryId: travel.id, expenseDate: iso(daysAgo(2)), description: 'Trip', countryCode: 'ZM', days: 0.3 })).status === 400, 'a per-diem of 0.3 days is refused')
    check((await call('POST', '/expenses/claims', tok.Ann, { claimType: 'per_diem', categoryId: travel.id, expenseDate: iso(daysAgo(2)), description: 'Trip', countryCode: 'ZZ', days: 1 })).status === 400, 'a per-diem for a country with no rate is refused')
    const pd = await call('POST', '/expenses/claims', tok.Ann, { claimType: 'per_diem', categoryId: travel.id, expenseDate: iso(daysAgo(2)), description: 'Trip', countryCode: 'ZM', days: 1.5 })
    check(pd.status === 201 && pd.data.homeAmount === 600, `per-diem 1.5 days x 400 = 600 (${pd.data?.homeAmount})`)
    check((await claim('Ann', { categoryId: '00000000-0000-4000-8000-000000000000' })).status === 404, 'an unknown category is a 404')
    await call('PATCH', `/expenses/config/categories/${travel.id}`, tok.Fiona, { receiptRequiredAbove: 100 })
    check((await claim('Ann', { expenseAmount: 150, description: 'no receipt', receiptNumber: undefined })).status === 400, 'above the receipt threshold a receipt number is required')
    const withR = await claim('Ann', { expenseAmount: 150, receiptNumber: 'REC-1', description: 'with receipt' })
    check(withR.status === 201, 'with a receipt number it is accepted')
    const dup = await claim('Ann', { expenseAmount: 150, receiptNumber: 'REC-1', description: 'with receipt' })
    check(dup.status === 409, `the same receipt number again is refused (${short(dup)})`)
    check((await claim('Ann', { expenseAmount: 150, receiptNumber: ' rec-1 ', description: 'other words' })).status === 409, 'the receipt number is matched ignoring spaces and capital letters')
    check((await claim('Ben', { expenseAmount: 150, receiptNumber: 'REC-1', description: 'Ben tries it' })).status === 409, 'a receipt number already on someone else\'s claim is refused')
    const noRec = await claim('Ben', { receiptNumber: undefined, expenseAmount: 60, description: 'Lunch with client' })
    check(noRec.status === 201, 'a claim without a receipt number is accepted once')
    check((await claim('Ben', { receiptNumber: undefined, expenseAmount: 60, description: 'Lunch with client' })).status === 409, '... and the identical one (date, category, amount, words) is refused')
    check((await claim('Ben', { receiptNumber: undefined, expenseAmount: 60, description: 'Dinner with client' })).status === 201, '... but a different description is allowed')
    await call('POST', `/expenses/claims/${noRec.data.id}/withdraw`, tok.Ben, {})
    check((await claim('Ben', { receiptNumber: undefined, expenseAmount: 60, description: 'Lunch with client' })).status === 201, 'a withdrawn claim does not block making it again')

    // ── A2. what would stop a person being paid, said at the moment they claim
    check((await call('GET', '/expenses/claims/payment-status', tok.Ann)).data.notices.length === 0, 'Ann (contract and checked bank details) gets no warning')
    const ben = (await call('GET', '/expenses/claims/payment-status', tok.Ben)).data.notices
    check(ben.length === 1 && /waiting for a Payroll admin/.test(ben[0]), `Ben is told his bank details are waiting to be checked (${ben})`)
    const cara = (await call('GET', '/expenses/claims/payment-status', tok.Cara)).data.notices
    check(cara.length === 2 && /running contract/.test(cara[0]) && /bank details/.test(cara[1]), `Cara is told about her missing contract and bank details (${cara.length})`)
    const caraClaim = await claim('Cara', { expenseAmount: 80, receiptNumber: 'CARA-0', description: 'warn me' })
    check(caraClaim.status === 201 && caraClaim.data.notices.length === 2, 'the same words come back when she submits her claim')
    await call('POST', `/expenses/claims/${caraClaim.data.id}/withdraw`, tok.Cara, {})

    // ── A3. receipts: a photo or PDF on the claim
    const upload = async (who, id, name, type, bytes) => { const f = new FormData(); f.append('file', new Blob([bytes], { type }), name); const r = await fetch(API + `/expenses/claims/${id}/receipts`, { method: 'POST', headers: { Authorization: 'Bearer ' + tok[who] }, body: f }); const j = await r.json().catch(() => ({})); return { status: r.status, data: j.data, body: j } }
    const RC = withR.data.id
    const up = await upload('Ann', RC, 'till-slip.pdf', 'application/pdf', Buffer.from('%PDF-1.4 test'))
    check(up.status === 201 && up.data.name === 'till-slip.pdf', `Ann adds a PDF receipt (${up.status} ${JSON.stringify(up.body).slice(0, 100)})`)
    check((await upload('Ann', RC, 'notes.txt', 'text/plain', Buffer.from('hello'))).status === 400, 'a text file is refused')
    check((await upload('Ann', RC, 'big.pdf', 'application/pdf', Buffer.alloc(5 * 1024 * 1024 + 10))).status === 400, 'a file over 5 MB is refused')
    check((await upload('Mia', RC, 'mine.pdf', 'application/pdf', Buffer.from('%PDF'))).status === 403, 'her manager cannot add one to her claim')
    const lst = await call('GET', `/expenses/claims/${RC}/receipts`, tok.Mia)
    check(lst.status === 200 && lst.data.length === 1 && !JSON.stringify(lst.data).includes('expenses/'), 'her manager can list the receipts, without the storage path')
    check((await call('GET', `/expenses/claims/${RC}/receipts`, tok.Gina)).status === 200, 'Finance can list them')
    check((await call('GET', `/expenses/claims/${RC}/receipts`, tok.Zed)).status === 404, 'a colleague cannot')
    const link = await call('GET', `/expenses/claims/${RC}/receipts/${up.data.id}`, tok.Mia)
    check(link.status === 200 && typeof link.data.url === 'string' && link.data.url.length > 10, 'a short-lived link opens the file')
    for (let i = 0; i < 4; i++) await upload('Ann', RC, `more${i}.pdf`, 'application/pdf', Buffer.from('%PDF-' + i))
    check((await upload('Ann', RC, 'sixth.pdf', 'application/pdf', Buffer.from('%PDF'))).status === 409, 'a sixth receipt is refused (5 a claim)')

    // ── B. who may do what
    const A1 = withR.data.id
    check((await call('POST', `/expenses/claims/${A1}/approve`, tok.Ann, {})).status === 403, 'the claimant cannot approve her own claim')
    check((await call('POST', `/expenses/claims/${A1}/approve`, tok.Zed, {})).status >= 400, "someone else's colleague cannot approve it")
    check((await call('POST', `/expenses/claims/${A1}/approve`, tok.Gina, {})).status >= 400, 'a payroll admin who is not her manager cannot do the manager step')
    check((await call('GET', `/expenses/claims/${A1}`, tok.Ben)).status === 404, "a colleague cannot open Ann's claim")
    check((await call('POST', `/expenses/claims/${A1}/approve`, tok.Mia, {})).status === 200, 'her manager approves')
    check((await call('POST', `/expenses/claims/${A1}/finance-approve`, tok.Mia, {})).status === 403, 'a manager cannot do the finance step')
    check((await call('POST', `/expenses/claims/${A1}/withdraw`, tok.Ann, {})).status >= 400, 'a claim cannot be withdrawn once approved')
    check((await call('POST', `/expenses/claims/${A1}/finance-approve`, tok.Fiona, {})).status === 200, 'finance approves')
    check((await call('POST', `/expenses/claims/${A1}/reject`, tok.Mia, { reason: 'late' })).status >= 400, 'it cannot be rejected after finance approval')
    // finance's own claim cannot be finance-approved by herself
    const own = await claim('Zed', { description: 'Zed trip' }); if (!own.data) console.log('ZED', short(own)) // Zed has no manager: the owner (HR) does the manager step
    check((await call('POST', `/expenses/claims/${own.data.id}/approve`, owner, {})).status === 200, 'a person with no manager is approved by the HR owner')

    check((await upload('Ann', A1, 'late.pdf', 'application/pdf', Buffer.from('%PDF'))).status === 409, 'a receipt cannot be added once finance has approved the claim')

    // ── C. paying through payroll
    const A2 = usd.data.id, B1 = (await claim('Ben', { expenseAmount: 200, receiptNumber: 'BEN-1', description: 'Ben fuel' })).data.id
    const C1 = (await claim('Cara', { expenseAmount: 80, receiptNumber: 'CARA-1', description: 'Cara parking' })).data.id
    const rejected = (await claim('Ann', { expenseAmount: 30, description: 'to reject' })).data.id
    await call('POST', `/expenses/claims/${rejected}/reject`, tok.Mia, { reason: 'Not business' })
    for (const id of [A2, B1, C1]) { await call('POST', `/expenses/claims/${id}/approve`, tok.Mia, {}); check((await call('POST', `/expenses/claims/${id}/finance-approve`, tok.Gina, {})).status === 200, 'finance approves a claim for payroll') }
    // finance sees what is waiting, and why some of it cannot be paid
    check((await call('GET', '/expenses/claims/awaiting-payroll', tok.Ann)).status === 403, 'an employee cannot see the waiting list')
    const wait = (await call('GET', '/expenses/claims/awaiting-payroll', tok.Gina)).data
    const wc = wait.find((c) => c.id === C1), wb = wait.find((c) => c.id === B1), wa = wait.find((c) => c.id === A2)
    check(wc && wc.canBePaid === false && wc.problems.some((p) => /running contract/.test(p)) && wc.problems.some((p) => /No bank details/.test(p)), "Cara's claim is listed as unable to be paid, with the reasons")
    check(wb && wb.canBePaid === true && wb.bank === 'unchecked' && wb.problems.some((p) => /not yet verified/.test(p)), "Ben's claim can be paid but his unchecked bank details are flagged")
    check(wa && wa.canBePaid && wa.problems.length === 0, "Ann's claim has no problem")
    const cyc = await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' })
    const cid = cyc.data.id
    await call('POST', `/payroll/cycles/${cid}/lock-attendance`, tok.Fiona)
    const run = await call('POST', `/payroll/cycles/${cid}/run`, tok.Fiona)
    check(run.status === 200, `payroll runs (${short(run).slice(0, 90)})`)
    const slips = await db.collection('payslips').find({ payrollCycleId: cid }).toArray()
    const slip = (n) => slips.find((s) => s.employeeId === ids[n])
    const reimb = (s) => (s?.lines || []).filter((l) => l.sourceRefType === 'reimbursement_claim')
    const sum = (a) => Math.round(a.reduce((t, l) => t + (l.amount ?? 0), 0) * 100) / 100
    check(slip('Ann') && sum(reimb(slip('Ann'))) === 650, `Ann's payslip carries her two approved claims, 150 + 500 (${sum(reimb(slip('Ann')))})`)
    check(slip('Ben') && sum(reimb(slip('Ben'))) === 200, `Ben's payslip carries his claim (${sum(reimb(slip('Ben')))})`)
    check(!slip('Cara'), 'Cara has no contract, so no payslip')
    const base = slip('Ben')
    // tax is not charged on reimbursements: Ann and Ben earn the same, so their tax and deductions must match
    const taxOf = (s) => sum((s.lines || []).filter((l) => /TAX|PAYE|NAPSA|NHIMA/.test(l.code || '')))
    check(Math.abs(taxOf(slip('Ann')) - taxOf(slip('Ben'))) < 0.01, 'reimbursements are not taxed (same tax for Ann and Ben)')
    await call('POST', `/payroll/cycles/${cid}/approve`, tok.Fiona)
    check((await call('POST', `/payroll/cycles/${cid}/finance-approve`, tok.Gina)).status === 200, 'second approval')
    const pre = await call('GET', `/payroll/cycles/${cid}/precheck`, tok.Gina)
    check(pre.status === 200 && pre.data.items.find((i) => i.key === 'bank_verified')?.count === 1, 'the checklist still counts unchecked bank details after approval, so the Finalise box can warn')
    const dis = await call('POST', `/payroll/cycles/${cid}/disburse`, tok.Gina)
    check(dis.data?.status === 'disbursed', 'finalised')
    const st2 = Object.fromEntries((await db.collection('reimbursement_claims').find({ _id: { $in: [A1, A2, B1, C1, rejected] } }).toArray()).map((c) => [c._id, c]))
    check(st2[A1].status === 'paid' && st2[A1].paidInCycleId === cid && st2[A2].status === 'paid', "Ann's claims are marked paid with the run that paid them")
    check(st2[B1].status === 'paid', "Ben's claim is marked paid")
    check(st2[C1].status === 'finance_approved' && !st2[C1].paidInCycleId, "Cara's claim (no contract) stays approved and unpaid")
    check(st2[rejected].status === 'rejected', 'a rejected claim stays rejected')
    const refused = await call('GET', `/payroll/cycles/${cid}/bank-file`, tok.Fiona)
    check(refused.status === 409 && /Ben Test/.test(refused.body.message || ''), 'the bank file refuses to be made while someone is left out for unverified bank details, and names them')
    const bank = await call('GET', `/payroll/cycles/${cid}/bank-file?allowPartial=true`, tok.Fiona)
    check(bank.status === 200 && bank.text.includes('1111222233'), "a partial bank file pays Ann's verified account")
    const annNet = slip('Ann').netPay ?? slip('Ann').net
    check(bank.text.includes(String(Number(annNet).toFixed(2))) || bank.text.includes(String(annNet)), `... with her net pay including the reimbursement (${annNet})`)
    check(!bank.text.includes('4444555566'), "Ben's unverified account is not in the file")
    finding("Ben's claim (and salary) is still marked paid when the run is finalised although the bank file leaves him out; the Finalise box now warns, and the waiting list flags him, but it does not block")

    // ── D. never paid twice
    const cyc2 = await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: '2026-12-01', payPeriodEnd: '2026-12-31' })
    await call('POST', `/payroll/cycles/${cyc2.data.id}/lock-attendance`, tok.Fiona)
    await call('POST', `/payroll/cycles/${cyc2.data.id}/run`, tok.Fiona)
    const slips2 = await db.collection('payslips').find({ payrollCycleId: cyc2.data.id }).toArray()
    check(slips2.every((s) => reimb(s).length === 0), 'the next month does not pay the same claims again')
    // privacy: a claim never shows bank details
    const open = await call('GET', `/expenses/claims/${A1}`, tok.Ann)
    check(!/bank|account/i.test(JSON.stringify(open.data).replace(/accountId/g, '')), "a claim's data holds no bank details")
  } catch (e) { failed++; console.log('✗ crashed:', e) } finally {
    if (tenantId) {
      const emps = await db.collection('employees').find({ tenantId }).project({ _id: 1 }).toArray()
      const users = await db.collection('users').find({ tenantId }).project({ _id: 1 }).toArray()
      await db.collection('refresh_tokens').deleteMany({ userId: { $in: users.map((u) => u._id) } })
      for (const c of await db.listCollections().toArray()) if (!['statutory_tables', 'salary_rule_categories', 'tenants'].includes(c.name)) await db.collection(c.name).deleteMany({ tenantId })
      void emps
      await db.collection('tenants').deleteOne({ _id: tenantId })
    }
    await mongoose.disconnect()
    console.log(`${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
  }
})()
