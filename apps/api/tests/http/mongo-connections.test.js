// Connections (accounting systems, SMS), statutory upload files, and SMS as a notification channel on the MongoDB API.
// Needs the API started with NOTIFY_CHANNELS including sms and the QuickBooks app keys set to anything (the sign-in link is built, no outside call is made):
//   NOTIFY_CHANNELS=inapp,email,whatsapp,sms QUICKBOOKS_CLIENT_ID=test QUICKBOOKS_CLIENT_SECRET=test API_PUBLIC_URL=http://localhost:4300
//   then: API=http://localhost:4300 node -r dotenv/config tests/http/mongo-connections.test.js   (removes its company)
const mongoose = require('mongoose')
const ROOT = process.env.API || 'http://localhost:4200'
const API = ROOT + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function call(method, path, token, body, raw) {
  const res = await fetch(API + path, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text, headers: res.headers }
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
  const { encryptField } = (require('../../dist/mongo-mode'), require('../../dist/shared/utils/crypto'))
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Conn Test ${stamp}`, fullName: 'Hana Owner', email: `cn${stamp}@example.com`, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken
    await call('PATCH', '/company', owner, { primaryCountry: 'ZM', baseCurrency: 'ZMW', payrollApprovals: 'one' })
    await db.collection('tenants').updateOne({ _id: tenantId }, { $set: { timezone: 'Africa/Lusaka' } })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n, w) => (await call('POST', '/employees', owner, { firstName: n, lastName: w, workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const mary = await mk('Mary', 'Banda'), fi = await mk('Fiona', 'Phiri'), paul = await mk('Paul', 'Zulu')
    const maryT = await login(owner, mary, `mary${stamp}@example.com`, ['employee'])
    const fiona = await login(owner, fi, `fiona${stamp}@example.com`, ['payroll_admin'])

    // ═════ the catalogue ═════
    check((await call('GET', '/connections', maryT)).status === 403, 'an employee cannot open connections')
    const cat = await call('GET', '/connections', fiona)
    const keys = (cat.data?.items ?? []).map((i) => i.key).sort().join()
    check(cat.status === 200 && keys === 'africastalking,quickbooks,sage,twilio,xero,zoho', `six connectors are listed (${keys})`)
    check(/\/api\/v1\/connections\/callback$/.test(cat.data.redirectUri), 'the sign-in return address is shown for the vendor app')
    const item = (k) => cat.data.items.find((i) => i.key === k)
    // every connector must work when the server calls it without passing its own fetch (a missing default broke Xero once)
    for (const k of ['quickbooks', 'xero', 'zoho', 'sage']) { const c = require('../../dist/integrations/connections/registry').erpOf(k); check(c && c.accounts.length <= 1 && c.refresh.length <= 1 && c.pushJournal.length <= 2 && c.exchangeCode.length <= 1, `${k}: accounts, refresh, push and exchange default to the real fetch`) }
    check(item('quickbooks').platformReady === true && item('xero').platformReady === false, 'an accounting system is "ready" only when the server has its app keys')

    // ═════ accounting system sign-in ═════
    const noKeys = await call('POST', '/connections/xero/connect', fiona)
    check(noKeys.status === 409 && /not set up on this server/.test(noKeys.body.message), 'Xero without server keys says so plainly')
    const con = await call('POST', '/connections/quickbooks/connect', fiona)
    const url = new URL(con.data?.url ?? 'http://x')
    check(con.status === 200 && url.host.includes('intuit.com') && url.searchParams.get('client_id') === 'test' && url.searchParams.get('redirect_uri').endsWith('/api/v1/connections/callback') && url.searchParams.get('state').includes('.'), `QuickBooks sign-in link is built (${url.host})`)
    const bad = await call('GET', '/connections/callback?state=forged.value&code=abc')
    check(bad.status === 302 && /error=/.test(bad.headers.get('location')), 'a forged sign-in return is refused')
    check((await call('POST', '/connections/quickbooks/enable', fiona, { enabled: true })).status === 409, 'it cannot be switched on before it is connected')
    check((await call('POST', '/connections/quickbooks/test', fiona)).data?.ok === false, 'testing an unconnected system fails in plain words')

    // ═════ SMS provider keys ═════
    const noUser = await call('PUT', '/connections/africastalking/config', fiona, { config: { apiKey: 'k', senderId: '' } })
    check(noUser.status === 400, 'a missing required key is refused')
    check((await call('PUT', '/connections/africastalking/config', fiona, { config: { username: 'sandbox', apiKey: 'secret-key-123', senderId: '' } })).status === 200, 'SMS keys are saved')
    const after = (await call('GET', '/connections', fiona)).data.items.find((i) => i.key === 'africastalking')
    check(after.connected && after.values.username === 'sandbox' && !JSON.stringify(after).includes('secret-key-123') && after.values.apiKey.startsWith('••'), 'the secret key is never sent back')
    const raw = await db.collection('company_connections').findOne({ tenantId, key: 'africastalking' })
    check(raw && !JSON.stringify(raw).includes('secret-key-123') && !!raw.configEnc, 'and it is stored encrypted')
    check((await call('PUT', '/connections/africastalking/config', fiona, { config: { username: 'sandbox', apiKey: '••••••••' } })).status === 200 && (await call('GET', '/connections', fiona)).data.items.find((i) => i.key === 'africastalking').values.apiKey.startsWith('••'), 'a blank secret keeps the saved one')
    check((await call('POST', '/connections/africastalking/enable', fiona, { enabled: true })).status === 200, 'the SMS provider is switched on')

    // ═════ SMS as a channel: company switch, person tick, reaches the provider ═════
    await db.collection('employees').updateOne({ _id: mary }, { $set: { mobileWork: '+260971000001' } })
    const at = await db.collection('activity_types').findOne({ tenantId })
    const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
    const assign = async (title) => { await call('POST', '/activities', owner, { activityTypeId: at._id, title, dueDate: day, assignedToId: mary }); await sleep(1500); return db.collection('notifications').find({ title: { $regex: title }, tenantId }).sort({ createdAt: -1 }).limit(1).next() }
    const sms = (n) => (n?.deliveries ?? []).find((d) => d.channel === 'sms')
    const ns = await call('GET', '/notification-settings', owner)
    check(ns.data.platform.sms === true && ns.data.platform.smsConnected === true && ns.data.settings.sms.enabled === false, 'the company sees SMS available, with the switch off by default')
    await call('PUT', '/notification-settings', owner, { ...ns.data.settings, quiet: { ...ns.data.settings.quiet, enabled: false } })
    let n = await assign('Sms one')
    check(/switched off for the company/.test(sms(n)?.reason ?? ''), 'SMS off for the company: nothing is sent')
    const cur = (await call('GET', '/notification-settings', owner)).data.settings
    await call('PUT', '/notification-settings', owner, { ...cur, sms: { enabled: true }, quiet: { ...cur.quiet, enabled: false } })
    n = await assign('Sms two')
    check(/turned this off/.test(sms(n)?.reason ?? ''), 'SMS on for the company, but Mary has not ticked it: nothing is sent')
    const prefs = (await call('GET', '/notifications/preferences', maryT)).data
    check(prefs.channels.sms === true && prefs.categories.every((c) => c.sms === false), 'Mary sees the Text message column, all unticked')
    await call('PUT', '/notifications/preferences', maryT, { prefs: { other: { sms: true } } })
    n = await assign('Sms three')
    check(['sent', 'failed'].includes(sms(n)?.status), `ticked by Mary: the message reaches the SMS provider (${sms(n)?.status}: ${sms(n)?.error ?? ''})`.slice(0, 160))
    const tst = await call('POST', '/notification-settings/test', owner, { channel: 'sms' })
    check(tst.status === 200 && tst.data.ok === false && /mobile number/.test(tst.data.message), 'the SMS test button says plainly the admin has no number')

    // ═════ a run, then the statutory files ═════
    const st = await call('POST', '/salary/structures/starter', fiona)
    const sid = st.data.id || st.data.structure?.id
    for (const [id, wage] of [[mary, 10000], [paul, 12000]]) { const c = await call('POST', '/leave/contracts', fiona, { employeeId: id, ctcAnnual: wage * 12, wageMonthly: wage, currency: 'ZMW', effectiveFrom: '2026-01-01', salaryStructureId: sid }); for (const s of ['draft', 'confirm', 'activate']) await call('POST', `/leave/contracts/${c.data.id}/${s}`, fiona, {}) }
    // Mary has an NRC and a NAPSA number on file (stored encrypted); Paul has none
    await db.collection('employee_identities').insertMany([{ _id: `i1${stamp}`, tenantId, employeeId: mary, documentType: 'nrc', numberEnc: encryptField('123456/10/1'), createdAt: new Date() }, { _id: `i2${stamp}`, tenantId, employeeId: mary, documentType: 'napsa_ssn', numberEnc: encryptField('SSN-777'), createdAt: new Date() }])
    const cid = (await call('POST', '/payroll/cycles', fiona, { payPeriodStart: '2026-11-01', payPeriodEnd: '2026-11-30' })).data.id
    await call('POST', `/payroll/cycles/${cid}/lock-attendance`, fiona)
    check((await call('POST', `/payroll/cycles/${cid}/run`, fiona)).data?.processed === 2, 'a run with two people')
    check((await call('GET', `/tax/statutory?cycleId=${cid}`, maryT)).status === 403, 'an employee cannot see statutory files')
    const list = await call('GET', `/tax/statutory?cycleId=${cid}`, fiona)
    const b = (k) => list.data?.find((x) => x.key === k)
    check(list.status === 200 && ['napsa_zm', 'nhima_zm', 'zra_paye'].every((k) => b(k)) && !b('kra_p10'), `Zambia gets the NAPSA, NHIMA and ZRA files (${list.data?.map((x) => x.key).join()})`)
    check(b('napsa_zm').problems.some((p) => /NRC/.test(p)) && b('napsa_zm').problems.some((p) => /employer/i.test(p)), `it lists what is missing in plain words (${b('napsa_zm').problems.join(' | ')})`)
    check(b('napsa_zm').verified === false && b('napsa_zm').notes.length > 0, 'a layout that is not confirmed against the authority says so')
    const file = await call('GET', `/tax/statutory/napsa_zm/file?cycleId=${cid}`, fiona)
    check(file.status === 200 && file.text.split(/\r?\n/).filter(Boolean).length === 3 && file.text.includes('123456/10/1') && file.text.includes('SSN-777'), 'the NAPSA file has a header and one row per person, with the decrypted numbers')
    check(/napsa/i.test(file.headers.get('content-disposition') ?? '') && /2026.?11/.test(file.headers.get('content-disposition') ?? ''), 'and a file name with the authority and month')
    check((await call('PUT', '/tax/statutory/employer-numbers', fiona, { napsa: '4455667', tpin: '1002003004' })).status === 200, 'the company saves its registration numbers')
    check(!(await call('GET', `/tax/statutory?cycleId=${cid}`, fiona)).data.find((x) => x.key === 'napsa_zm').problems.some((p) => /employer/i.test(p)), 'the employer-number warning clears')
    check((await call('POST', '/tax/statutory/napsa_zm/filed', fiona, { cycleId: cid, reference: 'ab' })).status === 400, 'filing needs a real reference number')
    check((await call('POST', '/tax/statutory/napsa_zm/filed', fiona, { cycleId: cid, reference: 'NAPSA-TRK-0091' })).status === 200 && (await call('GET', `/tax/statutory?cycleId=${cid}`, fiona)).data.find((x) => x.key === 'napsa_zm').filed?.reference === 'NAPSA-TRK-0091', 'the filing is recorded with the reference')

    // ═════ the journal goes to the connected accounting system (a pretend one) ═════
    const reg = require('../../dist/integrations/connections/registry')
    const store = require('../../dist/integrations/connections/store.mongo')
    const push = require('../../dist/integrations/connections/erp-push.mongo')
    const sent = []
    const fake = { key: 'xero', name: 'Xero (pretend)', envKeys: [], scopes: '', authorizeUrl: () => '', exchangeCode: async () => ({ accessToken: 'a' }), refresh: async (t) => ({ ...t, accessToken: 'renewed', expiresAt: Date.now() + 3600000 }), accounts: async () => [], pushJournal: async (t, j) => { sent.push({ t, j }); return { reference: 'JNL-1' } } }
    const orig = reg.erpOf; reg.erpOf = (k) => (k === 'xero' ? fake : orig(k))
    await store.saveTokens(tenantId, 'xero', { accessToken: 'old', refreshToken: 'r', expiresAt: Date.now() + 1000, tenantRef: 'org-1' })
    await store.setEnabled(tenantId, 'xero', true)
    check((await call('POST', `/payroll/cycles/${cid}/approve`, fiona)).status === 200, 'the run is approved (this company uses one approver)')
    const { buildJournal } = require('../../dist/modules/accounting/accounting.service')
    const j = await buildJournal(tenantId, cid)
    const r = await push.pushToErp(tenantId, j, null, cid)
    check(r?.provider === 'xero' && r.reference === 'JNL-1' && sent.length === 1 && sent[0].t.accessToken === 'renewed', 'the journal is posted to the connected system, with renewed tokens')
    check(sent[0].j.totals.debit === sent[0].j.totals.credit, 'and it balances')
    const savedTok = store.tokensOf(await store.getConn(tenantId, 'xero'))
    check(savedTok.accessToken === 'renewed', 'renewed tokens are kept for next time')
    let dup = null; try { await push.pushToErp(tenantId, j, null, cid) } catch (e) { dup = e }
    check(dup && dup.status === 409 && /already posted/.test(dup.message) && sent.length === 1, 'posting the same payroll twice is refused, so it is never booked twice')
    check((await push.pushToErp(tenantId, j, null, cid, true))?.reference === 'JNL-1' && sent.length === 2, 'unless the person chooses to post it again')
    await store.setEnabled(tenantId, 'xero', false)
    check((await push.pushToErp(tenantId, j, null, cid)) === null, 'with nothing connected the old signed webhook path is used')
    reg.erpOf = orig
    check((await call('DELETE', '/connections/africastalking', fiona)).status === 200 && (await call('GET', '/connections', fiona)).data.items.find((i) => i.key === 'africastalking').connected === false, 'a connection can be removed')
  } catch (e) { failed++; console.log('✗ crashed:', e.stack || e) }
  finally {
    if (tenantId) {
      for (const c of ['payslips', 'payroll_cycles', 'employee_contracts', 'salary_structures', 'employees', 'users', 'audit_logs', 'notifications', 'activities', 'activity_types', 'domain_events', 'company_connections', 'statutory_filings', 'employee_identities', 'journal_pushes']) await db.collection(c).deleteMany({ tenantId }).catch(() => {})
      await db.collection('tenants').deleteOne({ _id: tenantId }).catch(() => {})
    }
    await mongoose.disconnect()
  }
  console.log(`Connections: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
