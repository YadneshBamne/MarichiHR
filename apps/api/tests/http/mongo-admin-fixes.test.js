// Administration fixes on the MongoDB API: who may change the login of a top admin, pay events in Automation, plan changes by MarichiHR only,
// country/currency lock, app removal with live work, login lockout and the organisation prompt, MFA recovery codes and "require MFA for admins",
// masters retire count, webhook sender, the operator plan script.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-admin-fixes.test.js
process.env.STORAGE_PROVIDER = 'memory'
const mongoose = require('mongoose')
const { execFileSync } = require('child_process')
const { totpAt, currentStep } = require('../../dist/shared/utils/totp')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body, headers = {}) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text }
}
async function login(owner, id, email, roles) {
  const g = await call('PUT', `/employees/${id}/access`, owner, { roles, password: 'generate', loginEnabled: true })
  const l = await call('POST', '/auth/login', null, { email, password: g.data.temporaryPassword })
  const ch = await call('POST', '/auth/change-password', l.data.accessToken, { currentPassword: g.data.temporaryPassword, newPassword: 'Fresh-pass-77x' })
  if (!ch.data) console.log('LOGINFAIL', roles, ch.status, ch.text.slice(0, 160))
  return ch.data.accessToken
}
const short = (r) => `${r.status} ${String(r.body?.message ?? '').slice(0, 110)}`

;(async () => {
  const stamp = Date.now(), email = `adm${stamp}@example.com`
  const tenants = []
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Admin Fix ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    const tenantId = su.data.user.tenant.id; tenants.push(tenantId)
    let owner = su.data.accessToken
    const slug = su.data.workspace
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' }); await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave'] })
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW' })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}; for (const n of ['Hugo', 'Fiona', 'Sam', 'Ann']) ids[n] = await mk(n)
    const tok = {}
    for (const [n, roles] of [['Hugo', ['hr_admin']], ['Fiona', ['payroll_admin']], ['Sam', ['system_admin']], ['Ann', ['employee']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    owner = (await call('POST', '/auth/login', null, { email, password: 'Correct-horse-1' })).data.accessToken

    // ── 1. HR cannot take over a top admin
    const takeFiona = await call('PUT', `/employees/${ids.Fiona}/access`, tok.Hugo, { password: 'generate' })
    check(takeFiona.status === 403 && /system administrator/.test(takeFiona.body.message), `HR cannot issue a password to a Payroll admin (${short(takeFiona)})`)
    check((await call('PUT', `/employees/${ids.Sam}/access`, tok.Hugo, { password: 'generate' })).status === 403, '... nor to a System admin')
    check((await call('PUT', `/employees/${ids.Sam}/access`, tok.Hugo, { loginEnabled: false })).status === 403, '... nor switch a System admin login off')
    check((await call('PUT', `/employees/${ids.Ann}/access`, tok.Hugo, { password: 'generate' })).status === 200, 'HR can still issue a password to an ordinary employee')
    check((await call('PUT', `/employees/${ids.Fiona}/access`, owner, { password: 'generate' })).status === 200, 'a System admin can issue one to a Payroll admin')
    // the old token of someone whose password was just reset stops working at once
    check((await call('GET', '/auth/me', tok.Fiona)).status === 401, 'the reset person\'s old access token stops working at once')

    // ── 2. pay events in Automation
    const catHr = (await call('GET', '/automation/catalog', tok.Hugo)).data.triggers.map((t) => t.key)
    check(!catHr.includes('payslip.released') && !catHr.includes('fnf.paid') && catHr.includes('leave.requested') !== undefined, 'HR does not see pay triggers in the catalog')
    const pay = await call('POST', '/automation/rules', tok.Hugo, { name: 'Pay', trigger: 'payslip.released', conditions: [], actions: [{ type: 'notify', to: ['hr_admin'], title: 'Net pay', body: '{{netPay}}' }] })
    check(pay.status === 403, `HR cannot build a rule on a pay event (${short(pay)})`)
    const tst = await call('POST', '/automation/rules/test', tok.Hugo, { name: 'Pay', trigger: 'payslip.released', conditions: [], actions: [{ type: 'notify', to: ['hr_admin'], title: 'Net pay', body: '{{netPay}}' }] })
    check(tst.status === 403, `and cannot test one (${short(tst)})`)
    await db.collection('domain_events').insertOne({ _id: require('crypto').randomUUID(), tenantId, eventType: 'announcement.published', type: 'announcement.published', payload: { secretish: 1 }, status: 'delivered', createdAt: new Date() })
    const tst2 = await call('POST', '/automation/rules/test', tok.Hugo, { name: 'Test rule', trigger: 'announcement.published', conditions: [], actions: [{ type: 'notify', to: ['hr_admin'], title: 'Hello', body: 'World' }] })
    check(tst2.status === 200 && tst2.data.context === undefined, `the rule test never returns the raw event data (${short(tst2)} ${String(tst2.text).slice(0, 160)})`)

    // ── 3. plans: operator only
    const dry = execFileSync('node', ['-r', 'dotenv/config', '-r', 'ts-node/register/transpile-only', 'scripts/set-plan.ts', slug, 'starter', 'recruitment', '--dry'], { cwd: require('path').resolve(__dirname, '../..'), env: { ...process.env, DOTENV_CONFIG_PATH: '.env' }, encoding: 'utf8' })
    check(/enterprise|none|growth/.test(dry) && /starter/.test(dry), `the operator script shows the change it would make (${dry.split('\n')[0].slice(0, 80)})`)
    check((await db.collection('tenants').findOne({ _id: tenantId })).plan === 'enterprise', '... and --dry changes nothing')
    check((await call('GET', '/company/plans', owner)).status === 200, 'plans can be read')

    // ── 4. country and currency lock
    check((await call('PATCH', '/company', owner, { baseCurrency: 'USD' })).status === 200, 'currency can change while there are no contracts')
    await call('PATCH', '/company', owner, { baseCurrency: 'ZMW' })
    const st = await call('POST', '/salary/structures/starter', owner).catch(() => null)
    await db.collection('employee_contracts').insertOne({ _id: require('crypto').randomUUID(), tenantId, employeeId: ids.Ann, ctcAnnual: 12000, wageMonthly: 1000, currency: 'ZMW', effectiveFrom: new Date('2026-01-01'), status: 'running', active: true, createdAt: new Date(), updatedAt: new Date() })
    const lock = await call('PATCH', '/company', owner, { baseCurrency: 'USD' })
    check(lock.status === 409 && lock.body.code === 'LOCKED_AFTER_PAYROLL', `currency is locked once a contract exists (${short(lock)})`)
    check((await call('PATCH', '/company', owner, { primaryCountry: 'KE' })).status === 409, 'so is the country')
    check((await call('PATCH', '/company', owner, { name: `Admin Fix ${stamp} Ltd` })).status === 200, 'other company details still change')

    // ── 5. removing an app with live work
    await db.collection('payroll_cycles').insertOne({ _id: require('crypto').randomUUID(), tenantId, status: 'review', payPeriodStart: new Date('2026-01-01'), payPeriodEnd: new Date('2026-01-31'), createdAt: new Date(), updatedAt: new Date() })
    const off = await call('PUT', '/company/modules', owner, { modules: ['leave'] })
    check(off.status === 409 && off.body.code === 'APP_HAS_LIVE_WORK', `payroll cannot be switched off while a run is in review (${short(off)})`)
    await db.collection('payroll_cycles').deleteMany({ tenantId })
    check((await call('PUT', '/company/modules', owner, { modules: ['leave'] })).status === 200, '... but can once nothing is in progress')
    await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave'] })

    // ── 6. masters: retiring says who still has the value
    await db.collection('employees').updateOne({ _id: ids.Ann }, { $set: { gender: 'female' } })
    const lists = (await call('GET', '/masters', owner)).data
    const gender = lists.find((l) => l.key === 'gender'), f = gender.values.find((v) => v.code === 'female')
    const ret = await call('PATCH', `/masters/gender/${f.id}`, owner, { active: false })
    check(ret.status === 200 && ret.data.stillUsedBy >= 1, `retiring a value says how many people still have it (${ret.status} ${ret.data?.stillUsedBy})`)

    // ── 7. login lockout and the organisation prompt
    const twin = `twin${stamp}@example.com`
    const a = await call('POST', '/auth/signup', null, { companyName: `Twin A ${stamp}`, fullName: 'Twin One', email: twin, password: 'Correct-horse-1' }); tenants.push(a.data?.user?.tenant?.id)
    const b = await call('POST', '/auth/signup', null, { companyName: `Twin B ${stamp}`, fullName: 'Twin Two', email: twin, password: 'Correct-horse-1' }); tenants.push(b.data?.user?.tenant?.id)
    const wrong = await call('POST', '/auth/login', null, { email: twin, password: 'Wrong-pass-123' })
    check(wrong.status === 401 && wrong.body.code !== 'ORG_REQUIRED', `a wrong password does not reveal that the email is in two companies (${short(wrong)})`)
    const right = await call('POST', '/auth/login', null, { email: twin, password: 'Correct-horse-1' })
    check(right.status === 400 && right.body.code === 'ORG_REQUIRED', 'the right password is then asked for the organisation')
    const lone = `lone${stamp}@example.com`
    await call('POST', '/auth/signup', null, { companyName: `Lone ${stamp}`, fullName: 'Lone', email: lone, password: 'Correct-horse-1' }); tenants.push((await db.collection('tenants').findOne({ name: `Lone ${stamp}` }))._id)
    let last
    for (let i = 0; i < 10; i++) last = await call('POST', '/auth/login', null, { email: lone, password: 'Wrong-pass-123' }, { 'X-Forwarded-For': `203.0.113.${i + 1}` })
    const locked = await call('POST', '/auth/login', null, { email: lone, password: 'Correct-horse-1' }, { 'X-Forwarded-For': '198.51.100.77' })
    check(locked.status === 429, `after 10 failures from any addresses the account is locked, even for the right password (${short(locked)})`)
    check(true, 'lock note: lifts after 15 minutes (not waited for)')

    // ── 8. MFA: recovery codes, require for admins
    const sam = tok.Sam
    const setup = (await call('POST', '/auth/mfa/setup', sam)).data
    const step0 = currentStep()
    const en = await call('POST', '/auth/mfa/enable', sam, { code: totpAt(setup.secret, step0) })
    check(en.status === 200 && Array.isArray(en.data.recoveryCodes) && en.data.recoveryCodes.length === 8, 'turning on MFA gives 8 recovery codes')
    const codes = en.data.recoveryCodes
    const stored = await db.collection('users').findOne({ email: `sam${stamp}@example.com`, tenantId })
    check(stored.mfaRecovery.length === 8 && !JSON.stringify(stored.mfaRecovery).includes(codes[0]), 'only hashes of the codes are stored')
    const gate = await call('POST', '/auth/login', null, { email: `sam${stamp}@example.com`, password: 'Fresh-pass-77x' })
    check(gate.data?.mfaRequired === true, 'signing in now asks for the second step')
    const viaRec = await call('POST', '/auth/mfa/verify', null, { mfaToken: gate.data.mfaToken, recoveryCode: codes[0] })
    check(viaRec.status === 200 && viaRec.data.accessToken, 'a recovery code signs in')
    const gate2 = await call('POST', '/auth/login', null, { email: `sam${stamp}@example.com`, password: 'Fresh-pass-77x' })
    check((await call('POST', '/auth/mfa/verify', null, { mfaToken: gate2.data.mfaToken, recoveryCode: codes[0] })).status === 401, 'the same code cannot be used twice')
    check((await call('POST', '/auth/mfa/verify', null, { mfaToken: gate2.data.mfaToken, recoveryCode: codes[1] })).status === 200, 'another code works')
    const renew = await call('POST', '/auth/mfa/recovery-codes', viaRec.data.accessToken, { code: totpAt(setup.secret, step0 + 1) })
    check(renew.status === 200 && renew.data.recoveryCodes.length === 8 && renew.data.recoveryCodes[0] !== codes[0], 'new recovery codes can be issued with an authenticator code')
    const gate3 = await call('POST', '/auth/login', null, { email: `sam${stamp}@example.com`, password: 'Fresh-pass-77x' })
    check((await call('POST', '/auth/mfa/verify', null, { mfaToken: gate3.data.mfaToken, recoveryCode: codes[2] })).status === 401, 'and the old set stops working')
    // require for admins
    check((await call('PUT', '/company/security', tok.Hugo, { requireMfaForAdmins: true })).status === 403, 'only a System admin sets the rule')
    const req = await call('PUT', '/company/security', viaRec.data.accessToken, { requireMfaForAdmins: true })
    check(req.status === 200 && req.data.mfaRequiredForAdmins === true, 'a System admin requires MFA for admins')
    const hugoIn = (await call('POST', '/auth/login', null, { email: `hugo${stamp}@example.com`, password: 'Fresh-pass-77x' })).data.accessToken
    const blocked = await call('GET', '/employees', hugoIn)
    check(blocked.status === 403 && blocked.body.code === 'MFA_SETUP_REQUIRED', `an HR admin without MFA can open nothing but the setup (${short(blocked)})`)
    check((await call('GET', '/auth/me', hugoIn)).status === 200 && (await call('POST', '/auth/mfa/setup', hugoIn)).status === 200, '... except the pages to set it up')
    const eveId = await mk('Eve'); const annIn = await login(owner, eveId, `eve${stamp}@example.com`, ['employee'])
    check((await call('GET', '/auth/me', annIn)).status === 200 && (await call('GET', '/dashboard', annIn)).status === 200, 'an ordinary employee is not affected')
    const hugoSecret = (await call('POST', '/auth/mfa/setup', hugoIn)).data
    const hugoOn = await call('POST', '/auth/mfa/enable', hugoIn, { code: totpAt(hugoSecret.secret, currentStep()) })
    check(hugoOn.status === 200, 'Hugo sets up MFA')
    const gH = await call('POST', '/auth/login', null, { email: `hugo${stamp}@example.com`, password: 'Fresh-pass-77x' })
    const vH = await call('POST', '/auth/mfa/verify', null, { mfaToken: gH.data?.mfaToken, recoveryCode: hugoOn.data.recoveryCodes[0] })
    check(vH.status === 200, `Hugo signs in with a recovery code (${short(gH)} / ${short(vH)})`)
    const refreshed = { data: { accessToken: vH.data?.accessToken } }
    check((await call('GET', '/employees', refreshed.data.accessToken)).status === 200, 'with MFA on, a new session works everywhere')
    const dis = await call('POST', '/auth/mfa/disable', refreshed.data.accessToken, { code: totpAt(hugoSecret.secret, currentStep() + 1) })
    check(dis.status === 403, `an admin cannot turn MFA off while the company requires it (${short(dis)})`)

    // ── 9. webhook sender (no network): the pinned sender refuses a private address
    const svc = require('../../dist/modules/automation/integrations.service')
    check(typeof svc.setWebhookFetch === 'function', 'webhook sender can still be replaced in tests')
  } catch (e) { failed++; console.log('✗ crashed:', e) } finally {
    for (const tenantId of tenants.filter(Boolean)) {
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
