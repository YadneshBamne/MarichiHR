// Sets up the test (sandbox) company: "MarichiHR Sandbox", slug marichihr-sandbox. Run once against a running API, then save it with sandbox-snapshot.ts.
// Every person is made up and uses an address that can never receive mail. Logins and the API key are written to a file outside the repository.
//   API=https://<host> MONGO_URI=... MONGODB_DB=... OUT=C:/marichiHR-seed/Sandbox-logins.md node -r dotenv/config scripts/seed-sandbox.js
const crypto = require('crypto')
const fs = require('fs')
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
const OUT = process.env.OUT
if (!OUT) throw new Error('Set OUT to the file where logins are written (outside the repository)')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pw = () => crypto.randomBytes(9).toString('base64url') + '-Sb7'
async function call(method, path, token, body) {
  let res
  for (let i = 0; ; i++) { // a network hiccup is retried; the step after it must cope with the call having already worked
    try { res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) }); break } catch (e) { if (i >= 2) throw new Error(`${method} ${path}: ${e.message} ${e.cause?.code || ''}`); await sleep(2000) }
  }
  const text = await res.text(); let j; try { j = JSON.parse(text) } catch { j = { raw: text.slice(0, 200) } }
  return { status: res.status, data: j.data, msg: j.message }
}
const must = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${r.msg || ''}`); return r.data }
const DOMAIN = 'sandbox.marichihr.invalid'

;(async () => {
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  if (await db.collection('tenants').findOne({ slug: 'marichihr-sandbox' })) throw new Error('The sandbox company already exists')
  const ownerPw = pw(), logins = []
  const su = must(await call('POST', '/auth/signup', null, { companyName: 'MarichiHR Sandbox', fullName: 'Sandra Sandbox', email: `sandra@${DOMAIN}`, password: ownerPw }), 'signup')
  const tenantId = su.user.tenant.id
  logins.push(['Sandra Sandbox', 'HR admin and System admin (owner)', `sandra@${DOMAIN}`, ownerPw])
  await db.collection('tenants').updateOne({ _id: tenantId }, { $set: { plan: 'enterprise', sandbox: true, attendanceStartsOn: '2027-01-01' } })
  let owner = (await call('POST', '/auth/login', null, { email: `sandra@${DOMAIN}`, password: ownerPw })).data.accessToken
  must(await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave', 'attendance'] }), 'modules')
  must(await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW', payrollRounding: 'net' }), 'company')
  const root = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
  const units = {}
  for (const n of ['Finance', 'Operations', 'Sales']) units[n] = must(await call('POST', '/employees/org-units', owner, { name: n, type: 'department', parentId: root }), 'unit ' + n).id

  const people = [
    ['Mwila', 'Banda', 'Finance', ['payroll_admin']], ['Chanda', 'Phiri', 'Finance', ['payroll_admin']], ['Thandiwe', 'Mulenga', 'Operations', ['manager']], ['Joseph', 'Tembo', 'Sales', ['manager']],
    ['Bupe', 'Zulu', 'Operations', ['employee']], ['Kondwani', 'Lungu', 'Operations', ['employee']], ['Natasha', 'Mumba', 'Operations', ['employee']], ['Patrick', 'Sakala', 'Sales', ['employee']],
    ['Ruth', 'Chanda', 'Sales', ['employee']], ['Daniel', 'Mwale', 'Finance', ['employee']], ['Esther', 'Kunda', 'Sales', ['employee']],
  ]
  const ids = {}
  for (const [f, l, u] of people) {
    const email = `${f.toLowerCase()}.${l.toLowerCase()}@${DOMAIN}`
    const r = must(await call('POST', '/employees', owner, { firstName: f, lastName: l, workEmail: email, orgUnitId: units[u], hireDate: '2025-02-03', employmentType: 'full_time' }), 'person ' + f)
    ids[f] = r.employee.id
  }
  const mgr = { Operations: ids.Thandiwe, Sales: ids.Joseph, Finance: ids.Mwila }
  for (const [f, , u] of people) if (!['Thandiwe', 'Joseph', 'Mwila'].includes(f)) must(await call('PATCH', `/employees/${ids[f]}`, owner, { managerId: mgr[u] }), 'manager ' + f)
  const tok = {}
  for (const [f, l, , roles] of people) {
    const email = `${f.toLowerCase()}.${l.toLowerCase()}@${DOMAIN}`, p = pw()
    const g = must(await call('PUT', `/employees/${ids[f]}/access`, owner, { roles, password: p, loginEnabled: true }), 'access ' + f)
    const l1 = must(await call('POST', '/auth/login', null, { email, password: p }), 'login ' + f)
    if (l1.user?.mustChangePassword || g.mustChangePassword !== false) { const c = await call('POST', '/auth/change-password', l1.accessToken, { currentPassword: p, newPassword: p + 'x' }); tok[f] = c.data?.accessToken } else tok[f] = l1.accessToken
    logins.push([`${f} ${l}`, roles[0], email, tok[f] && (await call('POST', '/auth/login', null, { email, password: p + 'x' })).status === 200 ? p + 'x' : p])
  }
  // pay
  const st = must(await call('POST', '/salary/structures/starter', tok.Mwila), 'structure')
  const sid = st.id || st.structure?.id
  owner = (await call('POST', '/auth/login', null, { email: `sandra@${DOMAIN}`, password: ownerPw })).data.accessToken
  const wages = { Thandiwe: 14000, Joseph: 14500, Bupe: 7500, Kondwani: 8200, Natasha: 7900, Patrick: 9100, Ruth: 8800, Daniel: 10500, Esther: 8400}
  for (const [f, w] of Object.entries(wages)) {
    const c = must(await call('POST', '/leave/contracts', tok.Mwila, { employeeId: ids[f], ctcAnnual: w * 12, wageMonthly: w, currency: 'ZMW', effectiveFrom: '2025-02-03', salaryStructureId: sid }), 'contract ' + f)
    for (const s of ['draft', 'confirm']) must(await call('POST', `/leave/contracts/${c.id}/${s}`, tok.Mwila, {}), `${s} ${f}`)
    must(await call('POST', `/leave/contracts/${c.id}/activate`, tok.Chanda, {}), 'activate ' + f)
  }
  await sleep(2500)
  // one paid month, so there are payslips to read
  const cyc = must(await call('POST', '/payroll/cycles', tok.Mwila, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' }), 'cycle').id
  for (const [p, t] of [['lock-attendance', 'Mwila'], ['run', 'Mwila'], ['approve', 'Mwila'], ['finance-approve', 'Chanda'], ['disburse', 'Chanda']]) must(await call('POST', `/payroll/cycles/${cyc}/${p}`, tok[t], {}), p)
  // leave: one approved, one waiting
  const types = must(await call('GET', '/leave/types', tok.Bupe), 'types')
  const annual = types.find((t) => t.code === 'ANNUAL') || types[0]
  const day = (n) => { const d = new Date(Date.now() + n * 864e5); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) }
  const l1 = must(await call('POST', '/leave/requests', tok.Bupe, { leaveTypeId: annual.id, startDate: day(20), endDate: day(20), reason: 'Family visit' }), 'leave 1')
  must(await call('POST', `/leave/requests/${l1.id}/approve`, tok.Thandiwe, { comments: 'Enjoy' }), 'approve leave')
  must(await call('POST', '/leave/requests', tok.Patrick, { leaveTypeId: annual.id, startDate: day(30), endDate: day(31), reason: 'Waiting for a decision' }), 'leave 2')
  // a key for testing the integration API
  const key = must(await call('POST', '/automation/api-keys', owner, { name: 'Sandbox test key', scopes: ['employees:read', 'employees:write', 'org:read', 'leave:read', 'leave:write', 'attendance:read', 'attendance:write'] }), 'api key')
  const keyText = key.key || key.token || key.apiKey
  fs.writeFileSync(OUT, `# MarichiHR Sandbox: logins and test key\n\nCompany slug: marichihr-sandbox. Everything here is made up and resets every night at 23:00 Lusaka time.\nNo email, WhatsApp or text message is ever sent from this company.\n\n## Test API key (use as: Authorization: Bearer <key>)\n\n${keyText}\n\n## Logins\n\n${logins.map(([n, r, e, p]) => `- **${n}** (${r})\n  - Email: ${e}\n  - Password: ${p}`).join('\n')}\n`)
  console.log('sandbox ready:', tenantId, 'people', people.length + 1, 'file written')
  await mongoose.disconnect()
})().catch((e) => { console.log('FAILED:', e.message); process.exit(1) })
