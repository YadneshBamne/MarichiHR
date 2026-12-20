// The payroll run screen's backend on the MongoDB API: company choices (change limit, one or two approvers), the pre-run checklist, run progress and the
// kept run report, the review summary ("needs a look" with reasons), the paged people list, "paid at the bank", the payslip layout.
//   API=http://localhost:4300 node -r dotenv/config tests/http/mongo-payroll-screen.test.js      (removes its companies)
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
const short = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`

;(async () => {
  const stamp = Date.now()
  const tenants = []
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  const { encryptField } = (require('../../dist/mongo-mode'), require('../../dist/shared/utils/crypto'))
  const world = async (tag) => {
    const su = await call('POST', '/auth/signup', null, { companyName: `Screen ${tag} ${stamp}`, fullName: 'Hana Owner', email: `${tag}${stamp}@example.com`, password: 'Correct-horse-1' })
    tenants.push(su.data.user.tenant.id)
    const owner = su.data.accessToken
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n, w) => (await call('POST', '/employees', owner, { firstName: n, lastName: w, workEmail: `${n.toLowerCase()}${tag}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    return { su, owner, tenantId: su.data.user.tenant.id, unit, mk, tag }
  }
  const bank = (id) => db.collection('employees').updateOne({ _id: id }, { $set: { bankName: 'Zanaco', bankAccountNo: encryptField('0123456789'), bankIfscSwift: 'ZNCOZMLU', bankVerified: true } })
  try {
    // ═════ company A: the usual two approvers ═════
    const A = await world('a')
    const mary = await A.mk('Mary', 'Banda'), fi = await A.mk('Fiona', 'Phiri'), gi = await A.mk('Gina', 'Tembo'), noc = await A.mk('Nora', 'Nocontract'), nob = await A.mk('Ned', 'Nobank')
    const maryT = await login(A.owner, mary, `marya${stamp}@example.com`, ['employee'])
    const fiona = await login(A.owner, fi, `fionaa${stamp}@example.com`, ['payroll_admin'])
    const gina = await login(A.owner, gi, `ginaa${stamp}@example.com`, ['payroll_admin'])
    await bank(mary)
    const st = await call('POST', '/salary/structures/starter', fiona)
    const structureId = st.data.id || st.data.structure?.id
    const contract = async (id, wage, tok = fiona) => { const c = await call('POST', '/leave/contracts', tok, { employeeId: id, ctcAnnual: wage * 12, wageMonthly: wage, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: structureId }); for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, tok, {}); await call('POST', `/leave/contracts/${c.data.id}/activate`, tok === fiona ? gina : fiona, {}) }
    await contract(mary, 10000); await contract(nob, 12000)

    // ── settings
    const s0 = await call('GET', '/payroll/settings', fiona)
    check(s0.data?.changeLimitPct === 10 && s0.data.approvals === 'two' && s0.data.canChangeApprovals === false, `defaults: 10%, two approvers (${short(s0).slice(0, 100)})`)
    check((await call('GET', '/payroll/settings', maryT)).status === 403, 'an employee cannot read payroll settings')
    check((await call('PUT', '/payroll/settings', fiona, { changeLimitPct: 5 })).status === 200 && (await call('GET', '/payroll/settings', fiona)).data.changeLimitPct === 5, 'a Payroll admin sets the change limit')
    check((await call('PUT', '/payroll/settings', fiona, { changeLimitPct: 0 })).status === 400, 'a limit of 0 is refused')
    check((await call('PUT', '/payroll/settings', fiona, { approvals: 'one' })).status === 403, 'a Payroll admin cannot change how many approve')

    // ── before the run
    const cyc = await call('POST', '/payroll/cycles', fiona, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' })
    const cid = cyc.data.id
    const pre = await call('GET', `/payroll/cycles/${cid}/precheck`, fiona)
    const item = (k) => pre.data?.items?.find((i) => i.key === k)
    check(pre.status === 200 && pre.data.ready === false, `the checklist is not ready yet (${short(pre).slice(0, 100)})`)
    check(item('contract')?.count >= 3 && item('contract').people.some((p) => p.name === 'Nora Nocontract'), 'it lists people with no contract by name')
    check(item('bank')?.count >= 1 && item('bank').people.some((p) => p.name === 'Ned Nobank'), 'it lists people with no bank details')
    check(item('pending_inputs')?.status === 'ok', 'no extra item is waiting')
    await call('POST', `/payroll/cycles/${cid}/lock-attendance`, fiona)

    // ── an extra item added and not approved: the checklist warns
    const types = (await call('GET', '/salary/input-types', fiona)).data
    const bonusType = types?.find((t) => t.category === 'earnings') ?? types?.[0]
    const add = await call('POST', `/payroll/cycles/${cid}/inputs`, fiona, { employeeId: mary, inputTypeId: bonusType.id, amount: 500, description: 'Bonus' })
    check(add.status === 201, `an extra item is added (${short(add).slice(0, 100)})`)
    check((await call('GET', `/payroll/cycles/${cid}/precheck`, fiona)).data.items.find((i) => i.key === 'pending_inputs').count === 1, 'the checklist warns about the unapproved item')
    check((await call('POST', `/payroll/inputs/${add.data.id}/approve`, fiona)).status === 403, 'with two approvers the person who added an item cannot approve it')
    check((await call('POST', `/payroll/inputs/${add.data.id}/approve`, gina)).status === 200, 'a different Payroll admin approves it')

    // ── the run, its progress and its kept report
    const run = await call('POST', `/payroll/cycles/${cid}/run`, fiona)
    check(run.status === 200 && run.data.processed === 2, `the run pays the two with contracts (${short(run).slice(0, 100)})`)
    const cyc2 = (await call('GET', `/payroll/cycles/${cid}`, fiona)).data
    check(cyc2.progress?.done === cyc2.progress?.total && cyc2.progress?.total >= 5 && cyc2.approvalMode === 'two' && !!cyc2.runReport?.at, `the run left its progress and its report on the cycle (${JSON.stringify(cyc2.progress)})`)
    const rev = await call('GET', `/payroll/cycles/${cid}/review`, fiona)
    const grp = (k) => rev.data?.groups?.find((g) => g.key === k)
    check(rev.status === 200 && rev.data.inRun === 2 && rev.data.expected >= 5 && rev.data.leftOut >= 3, `the summary counts who is in and who is left out (${JSON.stringify([rev.data?.inRun, rev.data?.expected, rev.data?.leftOut])})`)
    check(grp('left_out')?.people.some((p) => p.name === 'Nora Nocontract' && p.detail === 'No current contract'), 'left-out people come with a plain reason')
    check(grp('no_bank')?.people.some((p) => p.name === 'Ned Nobank'), 'no bank details is a group with the person in it')
    const note = rev.data?.groups?.find((g) => g.key.startsWith('other'))
    check(!note || /^[0-9a-f-]{36}$/.test(note.people[0].id), 'notes from the calculation link to real people, so a person is counted once')
    check(!grp('pending_inputs') && grp('manual')?.people.some((p) => p.name === 'Mary Banda'), 'the approved extra item shows as information only')
    check(rev.data.blockers === 0 && rev.data.needsLook >= 4, `it counts what needs a look (${rev.data?.needsLook})`)
    check((await call('GET', `/payroll/cycles/${cid}/review`, maryT)).status === 403, 'an employee cannot open the review')
    // the report is kept: reading it again later gives the same answer
    check((await call('GET', `/payroll/cycles/${cid}/review`, fiona)).data.groups.length === rev.data.groups.length, 'the list is still there after reading it again')

    // ── people list: 20 a page, search, filter
    for (let i = 0; i < 20; i++) { const id = await A.mk(`Pat${String.fromCharCode(65 + i)}`, 'Person'); await bank(id); await contract(id, 8000 + i * 100) }
    await call('POST', `/payroll/cycles/${cid}/run`, fiona)
    const p1 = await call('GET', `/payroll/cycles/${cid}/people`, fiona)
    check(p1.status === 200 && p1.data.total === 22 && p1.data.items.length === 20 && p1.data.pages === 2, `22 people make 2 pages of 20 (${JSON.stringify([p1.data?.total, p1.data?.items?.length, p1.data?.pages])})`)
    const p2 = await call('GET', `/payroll/cycles/${cid}/people?page=2`, fiona)
    check(p2.data.items.length === 2 && !p2.data.items.some((i) => p1.data.items.some((j) => j.id === i.id)), 'page 2 has the rest, none repeated')
    check((await call('GET', `/payroll/cycles/${cid}/people?search=patc`, fiona)).data.items.map((i) => i.name).join() === 'PatC Person', 'search finds a person by name')
    const chk = await call('GET', `/payroll/cycles/${cid}/people?filter=check`, fiona)
    check(chk.data.items.some((i) => i.name === 'Ned Nobank') && chk.data.items.every((i) => i.flags.length), 'the "needs a look" filter shows only people with something to check')
    check(p1.data.departments.length >= 1 && (await call('GET', `/payroll/cycles/${cid}/people?orgUnitId=${A.unit}`, fiona)).data.total === 22, 'the department filter works')
    check(p1.data.items[0].code < p1.data.items[1].code && 'net' in p1.data.items[0], 'rows come sorted by code with their numbers')
    check((await call('POST', `/payroll/payslips/${p1.data.items[0].id}/withhold`, fiona, { withheld: true, reason: 'Check bank' })).status === 200 && (await call('GET', `/payroll/cycles/${cid}/people?filter=held`, fiona)).data.total === 1, 'held payslips can be filtered')

    // ── the limit is the company's own
    check((await call('GET', `/payroll/cycles/${cid}/variance-report`, fiona)).data.thresholdPct === 5, 'the change limit shown is the company setting')

    // ── approvals, paid at the bank
    check((await call('POST', `/payroll/cycles/${cid}/acknowledge`, fiona, { open: { left_out: 3, no_bank: 1 } })).status === 200, 'the approver can record that they looked at the list')
    check((await call('POST', `/payroll/cycles/${cid}/mark-paid`, fiona, { date: '2026-12-02' })).status === 400, 'paid at the bank cannot be recorded before finalising')
    await call('POST', `/payroll/cycles/${cid}/approve`, fiona)
    check((await call('POST', `/payroll/cycles/${cid}/finance-approve`, fiona)).status === 403, 'with two approvers the same person cannot approve twice')
    await call('POST', `/payroll/cycles/${cid}/finance-approve`, gina)
    check((await call('POST', `/payroll/cycles/${cid}/disburse`, gina)).data?.status === 'disbursed', 'a second admin completes the run')
    check((await call('POST', `/payroll/cycles/${cid}/mark-paid`, maryT, { date: '2026-12-02' })).status === 403, 'an employee cannot record payment')
    check((await call('POST', `/payroll/cycles/${cid}/mark-paid`, fiona, { date: '2999-01-01' })).status === 400, 'a future payment date is refused')
    const paid = await call('POST', `/payroll/cycles/${cid}/mark-paid`, fiona, { date: '2026-12-02', note: 'Paid through Zanaco' })
    check(paid.status === 200 && (await call('GET', `/payroll/cycles/${cid}`, fiona)).data.paidAt, `a Payroll admin records the payment (${short(paid).slice(0, 80)})`)
    check((await call('POST', `/payroll/cycles/${cid}/mark-paid`, fiona, { date: '2026-12-02' })).status === 409, 'it is recorded once')

    // ── the payslip layout
    check((await call('GET', '/payroll/payslip-template', maryT)).status === 403, 'an employee cannot open the payslip layout')
    const t0 = await call('GET', '/payroll/payslip-template', fiona)
    check(t0.data?.title === 'Payslip' && t0.data.accent === '#534AB7' && t0.data.showEmployerContributions === true, 'the standard layout is the default')
    const tpl = { title: 'Salary slip', accent: '#0a7a4b', headerNote: 'Confidential', footerNote: 'Questions? Ask HR.', showLogo: true, showEmployerContributions: false, showDays: true }
    check((await call('PUT', '/payroll/payslip-template', A.owner, { ...tpl, accent: 'red' })).status === 400, 'a colour that is not a colour is refused')
    check((await call('PUT', '/payroll/payslip-template', A.owner, tpl)).status === 200 && (await call('GET', '/payroll/payslip-template', fiona)).data.title === 'Salary slip', 'HR or a System admin saves the layout')
    const pv = await call('POST', '/payroll/payslip-template/preview', fiona, tpl)
    check(pv.data?.html.includes('Salary slip') && pv.data.html.includes('#0a7a4b') && pv.data.html.includes('Questions? Ask HR.') && !pv.data.html.includes('Pension (employer)'), 'the preview shows the choices on made-up pay')

    // ═════ how many approvers: only System admin, only with nothing in flight ═════
    check((await call('PUT', '/payroll/settings', A.owner, { approvals: 'one' })).status === 200, 'a System admin can switch to one approver when nothing is in progress')
    check((await call('PUT', '/payroll/settings', A.owner, { approvals: 'two' })).status === 200, '...and back')

    // ═════ company B: one approver, chosen while setting up ═════
    const B = await world('b')
    check((await call('PATCH', '/company', B.owner, { payrollApprovals: 'one' })).status === 200, 'a new company can choose one approver during setup')
    const bm = await B.mk('Beth', 'Mwale'), bp = await B.mk('Paul', 'Solo')
    const solo = await login(B.owner, bp, `paulb${stamp}@example.com`, ['payroll_admin'])
    await bank(bm)
    const stB = await call('POST', '/salary/structures/starter', solo)
    const cB = await call('POST', '/leave/contracts', solo, { employeeId: bm, ctcAnnual: 120000, wageMonthly: 10000, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: stB.data.id || stB.data.structure?.id })
    for (const s of ['draft', 'confirm', 'activate']) await call('POST', `/leave/contracts/${cB.data.id}/${s}`, solo, {})
    const cbid = (await call('POST', '/payroll/cycles', solo, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' })).data.id
    await call('POST', `/payroll/cycles/${cbid}/lock-attendance`, solo)
    const inp = await call('POST', `/payroll/cycles/${cbid}/inputs`, solo, { employeeId: bm, inputTypeId: bonusType.id ? (await call('GET', '/salary/input-types', solo)).data[0].id : '', amount: 100, description: 'Bonus' })
    check(inp.status === 201 && (await call('POST', `/payroll/inputs/${inp.data.id}/approve`, solo)).status === 200, 'in a one-approver company the same admin may approve an extra item')
    check((await call('POST', `/payroll/cycles/${cbid}/run`, solo)).data?.processed === 1, 'the run works')
    const view = await call('GET', `/payroll/cycles/${cbid}`, solo)
    check(view.data.approvalMode === 'one', 'the cycle says this company uses one approver')
    const ap = await call('POST', `/payroll/cycles/${cbid}/approve`, solo)
    check(ap.status === 200 && ap.data.financeApprovedBy === ap.data.approvedBy && ap.data.singleApproval === true, `one approval counts as both (${short(ap).slice(0, 120)})`)
    check((await call('POST', `/payroll/cycles/${cbid}/disburse`, solo)).data?.status === 'disbursed', 'the single admin can finalise the payroll')
    await db.collection('tenants').updateOne({ _id: B.tenantId }, { $set: { onboardedAt: new Date() } })
    check((await call('PATCH', '/company', B.owner, { payrollApprovals: 'two' })).status === 409, 'after setup the choice moves to Settings > Payroll')
    const setup = await call('GET', '/company/setup-status', B.owner)
    check(setup.data?.steps?.find((s) => s.key === 'payrollAdmin')?.title === 'A Payroll admin' && setup.data.steps.find((s) => s.key === 'payrollAdmin').done === true, 'the setup list asks for one Payroll admin, not two')
  } catch (e) { failed++; console.log('✗ crashed:', e.stack || e) }
  finally {
    for (const tid of tenants) {
      for (const c of ['payslips', 'payroll_cycles', 'payroll_inputs', 'employee_contracts', 'salary_structures', 'employees', 'users', 'audit_logs', 'notifications', 'domain_events', 'attendance_records']) await db.collection(c).deleteMany({ tenantId: tid }).catch(() => {})
      await db.collection('tenants').deleteOne({ _id: tid }).catch(() => {})
    }
    await mongoose.disconnect()
  }
  console.log(`Payroll screen: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
