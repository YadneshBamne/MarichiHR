// Company notification settings on the MongoDB API: email, WhatsApp (through a pretend MarichiTalks), phone alerts, consent, kinds, quiet hours,
// the monthly limit, the test button, the recent-messages list and the mobile-number check.
// Start the API like this (a pretend WhatsApp service listens on 4391 inside this test):
//   NOTIFY_CHANNELS=inapp,email,whatsapp EMAIL_TRANSPORT=log WHATSAPP_PROVIDER=marichitalks MARICHITALKS_API_KEY=testkey MARICHITALKS_URL=http://127.0.0.1:4391/send
//   then: API=http://localhost:4300 node -r dotenv/config tests/http/mongo-notify.test.js
const http = require('http')
const mongoose = require('mongoose')
const ROOT = process.env.API || 'http://localhost:4200'
const API = ROOT + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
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
  const calls = []
  const wa = http.createServer((q, s) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { calls.push(JSON.parse(b)); s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"statusCode":200,"data":{"messageId":"wamid.x"},"message":"Success"}') }) }).listen(4391)
  const stamp = Date.now(), email = `nt${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Notify Test ${stamp}`, fullName: 'Hana Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken
    await db.collection('tenants').updateOne({ _id: tenantId }, { $set: { primaryCountry: 'ZM', timezone: 'Africa/Lusaka' } })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'Tester', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const mary = await mk('Mary'), paul = await mk('Paul')
    await db.collection('employees').updateOne({ _id: mary }, { $set: { mobileWork: '+260971000001' } })
    await db.collection('employees').updateOne({ _id: paul }, { $set: { mobileWork: '0971000002' } }) // no country code
    const maryTok = await login(owner, mary, `mary${stamp}@example.com`, ['employee'])
    const maryUser = (await db.collection('employees').findOne({ _id: mary })).userId
    const at = await db.collection('activity_types').findOne({ tenantId })
    const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
    const assign = async (title) => { const r = await call('POST', '/activities', owner, { activityTypeId: at._id, title, dueDate: day, assignedToId: mary }); if (r.status !== 201) throw new Error('task ' + r.status); await sleep(1200); return db.collection('notifications').find({ userId: maryUser, title: { $regex: title } }).sort({ createdAt: -1 }).limit(1).next() }
    const del = (n, ch) => (n?.deliveries ?? []).find((d) => d.channel === ch)
    const put = (patch) => call('GET', '/notification-settings', owner).then((g) => call('PUT', '/notification-settings', owner, { ...g.data.settings, ...patch(g.data.settings) }))
    const tz = 'Africa/Lusaka'

    // ═════ who may see it, and the defaults ═════
    check((await call('GET', '/notification-settings', maryTok)).status === 403, 'an employee cannot open the company notification settings')
    const g0 = await call('GET', '/notification-settings', owner)
    check(g0.status === 200 && g0.data.settings.whatsapp.enabled === false && g0.data.settings.email.enabled && g0.data.platform.whatsapp === true && g0.data.settings.whatsapp.monthlyLimit === 2000 && g0.data.settings.quiet.from === '21:00', 'defaults: email on, WhatsApp off, 2,000 a month, quiet 21:00 to 07:00')
    check(g0.data.settings.whatsapp.kinds.marichihr_leave_update === true && g0.data.settings.whatsapp.kinds.marichihr_company_news === false, 'the five utility kinds are on and the marketing kinds are off')
    check((await call('PUT', '/notification-settings', owner, { ...g0.data.settings, quiet: { enabled: true, from: '25:00', to: '07:00' } })).status === 400, 'a bad time is refused')

    // ═════ company off, then on without consent ═════
    await put(() => ({ quiet: { enabled: false, from: '21:00', to: '07:00' } }))
    let n = await assign('Task one')
    check(del(n, 'email')?.status === 'sent' && del(n, 'whatsapp')?.status === 'skipped' && /switched off for the company/.test(del(n, 'whatsapp')?.reason), 'WhatsApp off for the company: email goes, WhatsApp is not sent and says why')
    await put((s) => ({ whatsapp: { ...s.whatsapp, enabled: true, kinds: { ...s.whatsapp.kinds, marichihr_general_update: true } } }))
    n = await assign('Task two')
    check(/not agreed/.test(del(n, 'whatsapp')?.reason ?? '') && calls.length === 0, 'WhatsApp on but Mary has not agreed: nothing is sent')
    let prefs = (await call('GET', '/notifications/preferences', maryTok)).data
    check(prefs.channels.whatsapp === true && prefs.whatsappConsent === false, "Mary's page shows WhatsApp, with her agreement still off")

    // ═════ she agrees ═════
    check((await call('PUT', '/notifications/preferences', maryTok, { whatsappConsent: true })).status === 200, 'Mary agrees to WhatsApp')
    n = await assign('Task three')
    check(del(n, 'whatsapp')?.status === 'sent' && calls.length === 1 && calls[0].destination === '260971000001' && calls[0].campaignId === 'marichihr_general_update' && calls[0].templateParams[0] === 'Mary', 'after she agrees the message goes through MarichiTalks to her number with her first name')

    // ═════ pay: the person may turn WhatsApp off, email stays ═════
    check((await call('PUT', '/notifications/preferences', maryTok, { prefs: { pay: { whatsapp: false, email: false } } })).status === 200, 'Mary turns pay off')
    prefs = (await call('GET', '/notifications/preferences', maryTok)).data
    const pay = prefs.categories.find((c) => c.key === 'pay')
    check(pay.whatsapp === false && pay.email === true, 'pay WhatsApp can be turned off but pay email stays on')

    // ═════ the person turns a kind off; the company turns a kind off ═════
    await call('PUT', '/notifications/preferences', maryTok, { prefs: { other: { whatsapp: false } } })
    n = await assign('Task four')
    check(/turned this off/.test(del(n, 'whatsapp')?.reason ?? '') && calls.length === 1, "Mary's own tick off stops it")
    await call('PUT', '/notifications/preferences', maryTok, { prefs: { other: { whatsapp: true } } })
    await put((s) => ({ whatsapp: { ...s.whatsapp, kinds: { ...s.whatsapp.kinds, marichihr_general_update: false } } }))
    n = await assign('Task five')
    check(/does not send this kind/.test(del(n, 'whatsapp')?.reason ?? '') && calls.length === 1, "the company's tick off stops that kind")
    await put((s) => ({ whatsapp: { ...s.whatsapp, kinds: { ...s.whatsapp.kinds, marichihr_general_update: true } } }))

    // ═════ quiet hours hold it; the job sends it later ═════
    const hh = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(d)
    await put(() => ({ quiet: { enabled: true, from: hh(new Date(Date.now() - 3600000)), to: hh(new Date(Date.now() + 3600000)) } }))
    n = await assign('Task six')
    check(del(n, 'whatsapp')?.status === 'held' && !!del(n, 'whatsapp')?.sendAt && calls.length === 1, 'in quiet hours the WhatsApp message is held, not sent')
    check(del(n, 'email')?.status === 'sent', 'email is not held')
    await put(() => ({ quiet: { enabled: false, from: '21:00', to: '07:00' } }))
    await db.collection('notifications').updateOne({ _id: n._id }, { $set: { 'deliveries.$[d].sendAt': new Date(Date.now() - 1000).toISOString() } }, { arrayFilters: [{ 'd.status': 'held' }] })
    // a system admin runs the job by hand (the owner is one)
    const run = await call('POST', '/system/jobs/notify-held/run', owner)
    n = await db.collection('notifications').findOne({ _id: n._id })
    check(run.status === 200 && del(n, 'whatsapp')?.status === 'sent' && calls.length === 2, `the held message is sent once the hours are over (${run.status})`)
    await call('POST', '/system/jobs/notify-held/run', owner)
    check(calls.length === 2, 'running the job again sends nothing twice')

    // ═════ monthly limit ═════
    const used = (await call('GET', '/notification-settings', owner)).data.usedThisMonth
    check(used === 2, `two WhatsApp messages are counted this month (${used})`)
    await put((s) => ({ whatsapp: { ...s.whatsapp, monthlyLimit: 3 } }))
    n = await assign('Task seven')
    check(del(n, 'whatsapp')?.status === 'sent' && calls.length === 3, 'the last message under the limit still goes')
    n = await assign('Task eight')
    check(/monthly WhatsApp limit/.test(del(n, 'whatsapp')?.reason ?? '') && calls.length === 3, 'at the limit WhatsApp stops')
    const warned = await db.collection('notifications').countDocuments({ tenantId, type: 'system.whatsapp_limit' })
    check(warned >= 1, 'the admins were warned about the limit')
    await put((s) => ({ whatsapp: { ...s.whatsapp, monthlyLimit: 2000 } }))

    // ═════ test button ═════
    check((await call('POST', '/notification-settings/test', owner, { channel: 'email' })).data?.ok === true, 'the test email works')
    const t1 = await call('POST', '/notification-settings/test', owner, { channel: 'whatsapp' })
    check(t1.data?.ok === false && /mobile number/.test(t1.data.message), 'the WhatsApp test says plainly that the admin has no mobile number')
    const ownerEmp = await db.collection('employees').findOne({ tenantId, userId: su.data.user.id })
    await db.collection('employees').updateOne({ _id: ownerEmp._id }, { $set: { mobileWork: '+260971000009' } })
    const t2 = await call('POST', '/notification-settings/test', owner, { channel: 'whatsapp' })
    check(t2.data?.ok === true && calls.length === 4 && calls[3].destination === '260971000009', 'with a number the WhatsApp test reaches it')
    check((await call('POST', '/notification-settings/test', maryTok, { channel: 'email' })).status === 403, 'an employee cannot send tests')

    // ═════ recent messages ═════
    const log = await call('GET', '/notification-settings/log', owner)
    check(log.status === 200 && log.data.items.length > 5 && log.data.counts.sent > 0 && log.data.counts.skipped > 0, 'the recent-messages list shows sent and not-sent with reasons')
    const logW = await call('GET', '/notification-settings/log?channel=whatsapp&status=sent', owner)
    check(logW.data.items.length === 3 && logW.data.items.every((r) => r.channel === 'whatsapp' && r.status === 'sent' && r.person === 'Mary Tester'), 'the list can be narrowed to one channel and result')

    // ═════ mobile numbers ═════
    const nums = await call('GET', '/notification-settings/numbers', owner)
    check(nums.data.bad === 1 && nums.data.fixable === 1 && nums.data.people[0].fixed === '+260971000002' && nums.data.good >= 2, 'the number check finds the one without a country code and proposes the fix')
    const fixed = await call('POST', '/notification-settings/numbers/fix', owner, { ids: [paul] })
    check(fixed.data?.fixed === 1 && (await db.collection('employees').findOne({ _id: paul })).mobileWork === '+260971000002', 'the number is fixed after HR approves')
    check((await call('GET', '/notification-settings/numbers', owner)).data.bad === 0, 'and the list is clear afterwards')

    // ═════ company switches WhatsApp off again; consent can be withdrawn ═════
    await put((s) => ({ whatsapp: { ...s.whatsapp, enabled: false } }))
    check((await call('GET', '/notifications/preferences', maryTok)).data.channels.whatsapp === false, "when the company switches WhatsApp off it disappears from Mary's page")
    check((await call('PUT', '/notifications/preferences', maryTok, { whatsappConsent: false })).status === 200 && (await call('GET', '/notifications/preferences', maryTok)).data.whatsappConsent === false, 'Mary can withdraw her agreement')
  } catch (e) { failed++; console.log('✗ crashed:', e.stack || e) }
  finally {
    if (tenantId) for (const c of ['notifications', 'activities', 'activity_types', 'employees', 'users', 'audit_logs', 'domain_events']) await db.collection(c).deleteMany({ tenantId }).catch(() => {})
    await db.collection('tenants').deleteOne({ _id: tenantId }).catch(() => {})
    await mongoose.disconnect(); wa.close()
  }
  console.log(`Notification settings: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
