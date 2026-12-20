// Pay design on the MongoDB API: contract safety (overlap, own pay, who activates, currency, caps), the audit trail and rule safety in Salary setup,
// salary revisions for pay made of fixed parts (components) with arrears from what was really paid, big-raise sign-off, pay review budgets and
// privacy, and the incentive fixes. One signup; the company is removed at the end.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-pay-design.test.js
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
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const stamp = Date.now(), email = `pdz${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const su = await call('POST', '/auth/signup', null, { companyName: `Pay Design ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' }); await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave'] })
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}; for (const n of ['Fiona', 'Gina', 'Hugo', 'Mia', 'Ann', 'Chi', 'Dee', 'Ed', 'Flo', 'Gus', 'Carl']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Fiona', ['payroll_admin']], ['Gina', ['payroll_admin']], ['Hugo', ['hr_admin']], ['Mia', ['manager']], ['Ann', ['employee']], ['Chi', ['employee']], ['Carl', ['compliance_officer']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    // the owner holds system_admin: log in again so the token is current
    owner = (await call('POST', '/auth/login', null, { email, password: 'Correct-horse-1' })).data.accessToken
    for (const n of ['Ann', 'Chi', 'Dee', 'Ed', 'Flo', 'Gus']) await db.collection('employees').updateOne({ _id: ids[n] }, { $set: { managerId: ids.Mia } })
    const st = await call('POST', '/salary/structures/starter', tok.Fiona); const sid = st.data.id || st.data.structure?.id
    const mkc = (who, emp, o = {}) => call('POST', '/leave/contracts', tok[who], { employeeId: ids[emp], ctcAnnual: 120000, wageMonthly: 10000, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: sid, ...o })
    const go = async (c, maker = 'Fiona', activator = 'Gina') => { for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, tok[maker], {}); return call('POST', `/leave/contracts/${c.data.id}/activate`, tok[activator], {}) }

    // ── A. contracts
    check((await mkc('Fiona', 'Ann', { wageMonthly: 5e9, ctcAnnual: 6e10 })).status === 400, 'a wage of five billion a month is refused')
    check((await mkc('Fiona', 'Ann', { ctcAnnual: 1000 })).status === 400, 'a yearly cost below twelve times the monthly wage is refused')
    check((await mkc('Fiona', 'Ann', { wageMonthly: 10000.005 })).status === 400, 'a part-cent wage is refused')
    const usd = await mkc('Fiona', 'Ann', { currency: 'USD' })
    check(usd.status === 400 && /ZMW/.test(usd.body.message), `a USD contract in a ZMW company is refused (${short(usd)})`)
    const noStruct = await mkc('Fiona', 'Ann', { salaryStructureId: undefined })
    check(noStruct.status === 201, 'a contract can be drafted without a structure')
    await call('POST', `/leave/contracts/${noStruct.data.id}/draft`, tok.Fiona, {})
    const cf = await call('POST', `/leave/contracts/${noStruct.data.id}/confirm`, tok.Fiona, {})
    check(cf.status === 400 && /salary structure/i.test(cf.body.message), `... but not confirmed without one (${short(cf)})`)
    await call('POST', `/leave/contracts/${noStruct.data.id}/cancel`, tok.Fiona, {})
    const ann = await mkc('Fiona', 'Ann')
    const sameAdmin = await (async () => { for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${ann.data.id}/${s}`, tok.Fiona, {}); return call('POST', `/leave/contracts/${ann.data.id}/activate`, tok.Fiona, {}) })()
    check(sameAdmin.status === 403 && /different Payroll admin/.test(sameAdmin.body.message), `the person who made a contract cannot activate it when another admin can (${short(sameAdmin)})`)
    check((await call('POST', `/leave/contracts/${ann.data.id}/activate`, tok.Gina, {})).status === 200, 'a second Payroll admin activates it')
    const overlap = await mkc('Fiona', 'Ann', { wageMonthly: 12000, ctcAnnual: 144000, effectiveFrom: '2026-06-01' })
    check(overlap.status === 409 && /salary revision/.test(overlap.body.message), `a second contract for the same days is refused and points to revisions (${short(overlap)})`)
    // own pay: the person whose contract it is can never create or activate it, and two admins in a two-admin company do not lock each other out
    const own = await mkc('Fiona', 'Fiona'); check(own.status === 403, `a payroll admin cannot write her own contract (${short(own)})`)
    const gc = await mkc('Fiona', 'Gina', { wageMonthly: 30000, ctcAnnual: 360000 })
    check(gc.status === 201, "Fiona writes Gina's contract")
    for (const s of ['draft', 'confirm']) await call('POST', `/leave/contracts/${gc.data.id}/${s}`, tok.Fiona, {})
    check((await call('POST', `/leave/contracts/${gc.data.id}/activate`, tok.Gina, {})).status === 403, 'Gina cannot activate her own pay')
    check((await call('POST', `/leave/contracts/${gc.data.id}/activate`, tok.Fiona, {})).status === 200, '... Fiona can, because nobody else is able to (no lock-out)')
    check((await db.collection('audit_logs').countDocuments({ tenantId, action: 'CONTRACT_CREATED', entityType: 'contract' })) >= 3, 'creating a contract is written to the audit log')
    check(!JSON.stringify(await db.collection('audit_logs').findOne({ tenantId, action: 'CONTRACT_CREATED' })).includes('10000'), 'and the pay figure is not in it')

    // ── B. salary setup: audit, rule safety, validation
    const full = (await call('GET', `/salary/structures/${sid}`, tok.Fiona)).data
    const rule = (c) => full.rules.find((r) => r.code === c)
    const del = await call('DELETE', `/salary/rules/${rule('BASIC').id}`, tok.Fiona)
    check(del.status === 409 && /GROSS|NHIMA/.test(del.body.message), `a rule that others use cannot be deleted (${short(del)})`)
    check((await call('PATCH', `/salary/rules/${rule('BASIC').id}`, tok.Fiona, { code: 'BASE' })).status === 409, 'nor renamed')
    check((await call('PATCH', `/salary/rules/${rule('BASIC').id}`, tok.Fiona, { sequence: 500 })).status === 409, 'nor moved after the rules that read it')
    check((await call('PATCH', `/salary/rules/${rule('HOUSING').id}`, tok.Fiona, { amountPercentage: 9999 })).status === 400, 'a percentage of 9999 is refused')
    check((await call('PATCH', `/salary/rules/${rule('HOUSING').id}`, tok.Fiona, { code: 'lowercase' })).status === 400, 'a rule code must be UPPER_CASE')
    check((await call('POST', '/salary/input-types', tok.Fiona, { name: 'Bad', code: 'x', category: 'whatever' })).status === 400, 'an input type with a bad body is refused')
    const it1 = await call('POST', '/salary/input-types', tok.Fiona, { name: 'Shift pay', code: 'SHIFT', category: 'earnings' })
    check(it1.status === 201 || it1.status === 200, 'a good input type is accepted')
    check((await call('POST', '/salary/input-types', tok.Fiona, { name: 'Shift pay', code: 'SHIFT', category: 'earnings' })).status === 409, '... and the same code twice is a 409, not a crash')
    const band = await call('POST', '/salary/grade-bands', tok.Fiona, { code: 'G1', name: 'Grade 1', salaryMin: 5000, salaryMid: 8000, salaryMax: 12000, currency: 'ZMW' })
    const bc = await mkc('Fiona', 'Ed', { gradeBandId: band.data.id }); check(bc.status === 201, 'a contract on a grade band')
    check((await call('PATCH', `/salary/grade-bands/${band.data.id}`, tok.Fiona, { active: false })).status === 409, 'a grade band in use cannot be archived')
    const link = await call('POST', `/salary/contracts/${ann.data.id}/link-structure`, tok.Fiona, { salaryStructureId: (await call('POST', '/salary/structures', tok.Fiona, { structureTypeId: full.structureType.id, name: 'Other', code: 'OTHER1' })).data.id })
    check(link.status === 409 && /salary revision/.test(link.body.message), `a running contract's structure cannot be swapped quietly (${short(link)})`)
    await wait(600)
    const aud = await db.collection('audit_logs').find({ tenantId, action: { $regex: '^SALARY_SETUP_' } }).toArray()
    check(aud.length >= 4 && aud.every((a) => a.userId) , `edits in Salary setup are logged with who did them (${aud.length} rows)`)

    // ── C. pay made of fixed parts: structure reading contract.comp.*
    const patch = (c, formula) => call('PATCH', `/salary/rules/${rule(c).id}`, tok.Fiona, { pythonCode: formula })
    check((await patch('BASIC', 'result = contract.comp.BASIC')).status === 200 && (await patch('HOUSING', 'result = contract.comp.HOUSING')).status === 200 && (await patch('TRANSPORT', 'result = contract.comp.TRANSPORT')).status === 200, 'the structure now reads fixed parts')
    const parts = { BASIC: 6000, HOUSING: 2500, TRANSPORT: 1500, NO_NAPSA: 0 }
    const chiNo = await mkc('Fiona', 'Chi', { components: { BASIC: 6000 } })
    for (const s of ['draft']) await call('POST', `/leave/contracts/${chiNo.data.id}/${s}`, tok.Fiona, {})
    const chiBad = await call('POST', `/leave/contracts/${chiNo.data.id}/confirm`, tok.Fiona, {})
    check(chiBad.status === 400 && /HOUSING/.test(chiBad.body.message), `a contract missing parts its structure reads cannot be confirmed (${short(chiBad)})`)
    await call('POST', `/leave/contracts/${chiNo.data.id}/cancel`, tok.Fiona, {})
    const chi = await mkc('Fiona', 'Chi', { components: parts }); check((await go(chi)).status === 200, 'Chi has a contract made of fixed parts')
    // two payroll months at the old terms
    const runMonth = async (a, b) => { const cid = (await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: a, payPeriodEnd: b })).data.id; await call('POST', `/payroll/cycles/${cid}/lock-attendance`, tok.Fiona); await call('POST', `/payroll/cycles/${cid}/run`, tok.Fiona); await call('POST', `/payroll/cycles/${cid}/approve`, tok.Fiona); await call('POST', `/payroll/cycles/${cid}/finance-approve`, tok.Gina); const d = await call('POST', `/payroll/cycles/${cid}/disburse`, tok.Gina); return { cid, d } }
    const oct = await runMonth('2026-10-01', '2026-10-31'), nov = await runMonth('2026-11-01', '2026-11-30')
    check(oct.d.data?.status === 'disbursed' && nov.d.data?.status === 'disbursed', 'October and November are paid')
    const chiSlip = await db.collection('payslips').findOne({ payrollCycleId: nov.cid, employeeId: ids.Chi })
    check(chiSlip && chiSlip.grossEarnings === 10000, `Chi is paid from the parts: gross 10,000 (${chiSlip?.grossEarnings})`)
    // revision
    const rv = (o) => call('POST', '/salary-revisions', tok.Fiona, { employeeId: ids.Chi, newCtcAnnual: 144000, newWageMonthly: 12000, effectiveFrom: '2026-11-01', reason: 'Annual raise', ...o })
    const r0 = await rv({}); check(r0.status === 400 && /fixed parts/.test(r0.body.message), `a revision without the new parts is refused in plain words (${short(r0)})`)
    check((await rv({ components: { BASIC: 7200 } })).status === 400, 'with parts missing it is refused')
    const r1 = await rv({ components: { BASIC: 7200, HOUSING: 3000, TRANSPORT: 1800, NO_NAPSA: 0 } })
    check(r1.status === 201 && r1.data.newComponents?.BASIC === 7200, `with every part it is accepted (${short(r1)})`)
    const pend = (await call('GET', '/salary-revisions?status=pending', tok.Fiona)).data.find((x) => x.id === r1.data.id)
    if (!pend || Math.abs(pend.arrearsAmount - 2000) > 0.01) console.log('DEBUG pend', JSON.stringify(pend), JSON.stringify((await db.collection('payslips').findOne({ payrollCycleId: nov.cid, employeeId: ids.Chi }))?.lines.map((l) => [l.category, l.code, l.amount, l.sourceRefType])), (await db.collection('payslips').findOne({ payrollCycleId: nov.cid, employeeId: ids.Chi }))?.contractId)
    check(pend && Math.abs(pend.arrearsAmount - 2000) < 0.01 && pend.arrearsDetail.length === 1, `arrears come from what was paid in November: 10,000 x 20% = 2,000 (${pend?.arrearsAmount})`)
    check((await call('POST', `/salary-revisions/${r1.data.id}/approve`, tok.Fiona, {})).status === 403, 'the proposer cannot approve')
    const ap = await call('POST', `/salary-revisions/${r1.data.id}/approve`, tok.Gina, { note: 'ok' })
    check(ap.status === 200, `a different admin approves (${short(ap)})`)
    const chiContracts = await db.collection('employee_contracts').find({ employeeId: ids.Chi, active: true }).sort({ effectiveFrom: 1 }).toArray()
    const newer = chiContracts[chiContracts.length - 1]
    check(newer.components?.BASIC === 7200 && newer.components?.NO_NAPSA === 0 && newer.wageMonthly === 12000, 'the new contract keeps every part, with the new amounts and the NO_NAPSA flag')
    await wait(700)
    check((await call('GET', '/notifications?limit=30', tok.Chi)).data.items.some((n) => n.type === 'salary.revised' && !/\d{4,}/.test(n.body.replace(/\d{4}-\d{2}-\d{2}/, ''))), 'Chi is told her pay changes, without any amount in the message')
    // a second revision builds on the first (no overlap), including a far-future one
    const r2 = await rv({ newCtcAnnual: 156000, newWageMonthly: 13000, effectiveFrom: '2027-03-01', components: { BASIC: 7800, HOUSING: 3250, TRANSPORT: 1950, NO_NAPSA: 0 } })
    check(r2.status === 201, `a second revision is raised from the latest contract (${short(r2)})`)
    check((await call('POST', `/salary-revisions/${r2.data.id}/approve`, tok.Gina, {})).status === 200, '... and approved')
    const r3 = await rv({ newCtcAnnual: 168000, newWageMonthly: 14000, effectiveFrom: '2027-06-01', components: { BASIC: 8400, HOUSING: 3500, TRANSPORT: 2100, NO_NAPSA: 0 } })
    check((await call('POST', `/salary-revisions/${r3.data.id}/approve`, tok.Gina, {})).status === 200, 'a third one on top of a future-dated one')
    const chain = await db.collection('employee_contracts').find({ employeeId: ids.Chi, active: true, status: { $in: ['running', 'confirmed'] } }).sort({ effectiveFrom: 1 }).toArray()
    check(chain.every((c, i) => i === 0 || (chain[i - 1].effectiveUntil && chain[i - 1].effectiveUntil < c.effectiveFrom)), `the contracts follow each other with no overlap (${chain.length})`)
    // a big rise needs a System admin first (default 25%)
    const annBig = await call('POST', '/salary-revisions', tok.Fiona, { employeeId: ids.Ann, newCtcAnnual: 360000, newWageMonthly: 30000, effectiveFrom: '2027-03-01', reason: 'Promotion' })
    check(annBig.status === 201 && annBig.data.needsSignoff === true, 'a 200% rise is marked as needing a System admin')
    check((await call('POST', `/salary-revisions/${annBig.data.id}/approve`, tok.Gina, {})).status === 409, 'a Payroll admin cannot approve it alone')
    check((await call('POST', `/salary-revisions/${annBig.data.id}/signoff`, tok.Gina, {})).status === 403, 'a Payroll admin cannot sign it off')
    check((await call('POST', `/salary-revisions/${annBig.data.id}/signoff`, owner, {})).status === 200, 'the System admin signs it off')
    check((await call('POST', `/salary-revisions/${annBig.data.id}/approve`, tok.Gina, {})).status === 200, '... and then it can be approved')
    // HR reading the audit log never sees the figures
    const rvAudit = async (t) => (await call('GET', '/audit?action=SALARY_REVISION_RAISED&limit=20', t)).data
    const hrView = JSON.stringify(await rvAudit(tok.Hugo)), payView = JSON.stringify(await rvAudit(tok.Carl))
    check(!/"to":\s*1[0-9]{4}/.test(hrView) && /••••/.test(hrView), 'HR sees the revision in the audit log with the pay figures hidden')
    check(/12000|13000/.test(payView), 'a Compliance officer sees them')

    // ── D. pay review
    const dee = await mkc('Fiona', 'Dee', { components: parts }); await go(dee)
    const ed = (await db.collection('employee_contracts').findOne({ employeeId: ids.Ed, status: 'new' })) // Ed's band contract is still in 'new'
    if (ed) await go({ data: { id: ed._id } })
    const flo = await mkc('Fiona', 'Flo', { components: parts }); await go(flo)
    const cyc = await call('POST', '/comp-reviews', tok.Fiona, { name: `Review ${stamp}`, effectiveFrom: '2027-09-01', budgetPercent: 1 })
    check(cyc.status === 200 || cyc.status === 201, `a review opens (${short(cyc)})`)
    const cid = cyc.data.id
    await call('POST', `/comp-reviews/${cid}/recommend`, tok.Mia, { items: [{ employeeId: ids.Dee, increasePercent: 10 }] })
    const my1 = (await call('GET', `/comp-reviews/${cid}/my-team`, tok.Mia)).data
    check(my1.totals.used === null && my1.totals.usedOfBudgetPercent === null && my1.totals.overBudget === false, "one recommendation reveals nothing: no 'used' figure that would give away the person's pay")
    await call('POST', `/comp-reviews/${cid}/recommend`, tok.Mia, { items: [{ employeeId: ids.Ed, increasePercent: 10 }, { employeeId: ids.Flo, increasePercent: 10 }, { employeeId: ids.Ann, increasePercent: 10 }, { employeeId: ids.Chi, increasePercent: 10 }] })
    const my2 = (await call('GET', `/comp-reviews/${cid}/my-team`, tok.Mia)).data
    check(my2.totals.usedOfBudgetPercent > 0, `with enough recommendations the budget use is shown (${my2.totals.usedOfBudgetPercent}%)`)
    const rev = (await call('GET', `/comp-reviews/${cid}/review`, tok.Fiona)).data.recommendations
    const recOf = (n) => rev.find((r) => r.employeeId === ids[n])
    const over = await call('POST', `/comp-reviews/recommendations/${recOf('Dee').id}/decide`, tok.Fiona, { approve: true })
    check(over.status === 409 && /over its budget/.test(over.body.message), `approving past the team's budget is refused (${short(over)})`)
    const okOver = await call('POST', `/comp-reviews/recommendations/${recOf('Dee').id}/decide`, tok.Fiona, { approve: true, overrideReason: 'Retention case agreed with the owner' })
    check(okOver.status === 200 && okOver.data.overBudgetBy > 0, 'with a written reason it is approved, and the overspend is recorded')
    await call('POST', `/comp-reviews/recommendations/${recOf('Flo').id}/decide`, tok.Fiona, { approve: true, overrideReason: 'Agreed with the owner too' })
    await db.collection('employee_contracts').updateMany({ employeeId: ids.Ed }, { $set: { status: 'cancelled' } }) // Ed leaves: no running contract
    await call('POST', `/comp-reviews/recommendations/${recOf('Ed').id}/decide`, tok.Fiona, { approve: true, overrideReason: 'Agreed before he left' })
    await wait(500)
    const apply = await call('POST', `/comp-reviews/${cid}/apply`, tok.Fiona)
    check(apply.status === 200 && apply.data.revisions === 2 && apply.data.skipped.length === 1 && /Ed T/.test(apply.data.skipped[0].name) && /No running contract/.test(apply.data.skipped[0].reason), `apply says who was left out and why (${JSON.stringify(apply.data).slice(0, 160)})`)
    check((await call('GET', '/comp-reviews', tok.Fiona)).data.find((c) => c.id === cid).status === 'open', 'the review stays open while anyone is left out, so it can be fixed and applied again')
    const revs = (await call('GET', '/salary-revisions?status=pending', tok.Fiona)).data
    const deeRev = revs.find((x) => x.employeeId === ids.Dee)
    check(deeRev && deeRev.newComponents.BASIC === 6600 && deeRev.newComponents.NO_NAPSA === 0, `Dee's raise scales every part (BASIC 6000 to 6600) and keeps the flag (${JSON.stringify(deeRev?.newComponents)})`)
    check((await db.collection('audit_logs').countDocuments({ tenantId, action: { $in: ['COMP_REVIEW_OPENED', 'COMP_RECOMMENDATION_APPROVED', 'COMP_REVIEW_APPLIED'] } })) >= 4, 'the review is audited: opened, each decision, applied')
    await wait(500)
    check((await call('GET', '/notifications?limit=30', tok.Mia)).data.items.some((n) => n.type === 'salary.review' && /approved/.test(n.title)), 'the manager is told what was decided on her recommendation')

    // ── E. incentives
    const types = (await call('GET', '/incentives/types', tok.Hugo)).data
    const spot = types.find((t) => t.code === 'SPOT')
    const nom = async (emp, amount) => call('POST', '/incentives', tok.Mia, { employeeId: ids[emp], typeId: spot.id, amount, reason: 'Great work' })
    const n1 = await nom('Ann', 200); check(n1.status === 201, `a manager nominates (${short(n1)})`)
    check((await call('POST', `/incentives/${n1.data.id}/approve`, tok.Hugo, {})).status === 200, 'HR approves')
    check((await call('POST', `/incentives/${n1.data.id}/cancel`, tok.Mia, {})).status === 403, 'once approved, the nominating manager cannot cancel it')
    check((await call('POST', `/incentives/${n1.data.id}/cancel`, tok.Hugo, {})).status === 200, 'HR can cancel an approved award')
    const n2 = await nom('Ann', 250); await call('POST', `/incentives/${n2.data.id}/approve`, tok.Hugo, {})
    const n3 = await nom('Gus', 100); await call('POST', `/incentives/${n3.data.id}/approve`, tok.Hugo, {})
    const cycOpen = await call('POST', '/payroll/cycles', tok.Fiona, { payPeriodStart: '2027-01-01', payPeriodEnd: '2027-01-31' })
    const post = await call('POST', '/incentives/post', tok.Fiona, { cycleId: cycOpen.data.id, incentiveIds: [n2.data.id, n3.data.id] }); if (!post.data) console.log('POSTERR', post.status, post.text.slice(0, 300), cycOpen.status)
    check(post.status === 200 && post.data.posted === 1 && post.data.skipped.length === 1 && /Gus/.test(post.data.skipped[0].employee) && /contract/.test(post.data.skipped[0].reason), `posting skips someone with no running contract and says so (${JSON.stringify(post.data).slice(0, 150)})`)
    await wait(500)
    check((await call('GET', '/notifications?limit=30', tok.Ann)).data.items.some((n) => n.type === 'incentive.awarded' && /payroll/.test(n.title)), 'Ann is told her award is in the payroll')
    // its payroll input disappears: the award goes back to approved
    await db.collection('payroll_inputs').deleteMany({ payrollCycleId: cycOpen.data.id })
    const back = (await call('GET', '/incentives', tok.Fiona)).data.find((i) => i.id === n2.data.id)
    check(back.status === 'approved', 'a posted award whose payroll line was removed returns to approved, so it is never lost')
    // rating-based variable pay: HR sees no amount
    await db.collection('incentives').insertOne({ _id: require('crypto').randomUUID(), tenantId, employeeId: ids.Chi, typeId: spot.id, amount: 1234.5, currency: 'ZMW', reason: 'Variable pay: Annual review', formula: 'secret working', status: 'nominated', nominatedByUserId: 'x', createdAt: new Date(), updatedAt: new Date() })
    const hrRows = (await call('GET', '/incentives', tok.Hugo)).data, payRows = (await call('GET', '/incentives', tok.Fiona)).data
    const hv = hrRows.find((i) => /Variable pay/.test(i.reason)), pv = payRows.find((i) => /Variable pay/.test(i.reason))
    check(hv && hv.amount === null && hv.amountHidden && hv.formula === null && pv.amount === 1234.5, 'HR sees a rating-based award without its amount, Payroll sees it')
    check(hrRows.length >= payRows.length - 1, 'HR sees every nomination they must decide on')
    // two nominations at once cannot both fit a small budget
    const bud = await call('POST', '/incentives/budgets', tok.Hugo, { managerEmployeeId: ids.Mia, periodStart: '2026-01-01', periodEnd: '2027-12-31', amount: 6000 })
    check(bud.status === 201 || bud.status === 200, `a budget of 6,000 for Mia (${short(bud)})`)
    const both = await Promise.all([nom('Ann', 3000), nom('Flo', 3000)])
    check(both.filter((r) => r.status === 201).length === 1, `of two simultaneous 3,000 nominations exactly one is kept (${both.map((r) => short(r))})`)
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
