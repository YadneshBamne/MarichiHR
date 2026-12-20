// Workplace fixes on the MongoDB API: grievances (about whom, HR business partner scope, reopening), announcements (typo or new version),
// holidays (locked periods, clean-up of leave and absences, duplicate calendars, stale optional picks), policies (blocked people can still raise
// a grievance, System admins see every question), community (mentions, reports, kudos limit, own posts).
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-workplace-fixes.test.js
process.env.STORAGE_PROVIDER = 'memory'
const crypto = require('crypto')
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text }
}
async function login(owner, id, email, roles, extra = {}) {
  const g = await call('PUT', `/employees/${id}/access`, owner, { roles, password: 'generate', loginEnabled: true, ...extra })
  if (!g.data) throw new Error(`access ${email}: ${g.status} ${g.text.slice(0, 120)}`)
  const l = await call('POST', '/auth/login', null, { email, password: g.data.temporaryPassword })
  return (await call('POST', '/auth/change-password', l.data.accessToken, { currentPassword: g.data.temporaryPassword, newPassword: 'Fresh-pass-77x' })).data.accessToken
}
const short = (r) => `${r.status} ${String(r.body?.message ?? '').slice(0, 110)}`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const ymd = (d) => d.toISOString().slice(0, 10)

;(async () => {
  const stamp = Date.now(), email = `wf${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Workplace Fix ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    await call('PUT', '/company/plan', owner, { plan: 'enterprise' })
    await call('PUT', '/company/modules', owner, { modules: ['payroll', 'leave', 'attendance'] })
    const root = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const sales = crypto.randomUUID()
    await db.collection('org_units').insertOne({ _id: sales, tenantId, name: 'Sales', type: 'department', parentId: root, active: true, createdAt: new Date(), updatedAt: new Date() })
    const mk = async (n, unit = root) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = {}
    for (const n of ['Hugo', 'Hana', 'Bea', 'Mary', 'Paul', 'Syd']) ids[n] = await mk(n)
    for (const n of ['Sam', 'Sue']) ids[n] = await mk(n, sales)
    const tok = {}
    for (const [n, roles] of [['Hugo', ['hr_admin']], ['Hana', ['hr_admin']], ['Mary', ['employee']], ['Paul', ['employee']], ['Sam', ['employee']], ['Sue', ['employee']], ['Syd', ['system_admin']]]) tok[n] = await login(owner, ids[n], `${n.toLowerCase()}${stamp}@example.com`, roles)
    tok.Bea = await login(owner, ids.Bea, `bea${stamp}@example.com`, ['hr_admin'])
    check((await call('PUT', `/employees/${ids.Bea}/access`, owner, { hrScopeUnitIds: [sales] })).status === 200, 'Bea becomes an HR business partner for Sales')
    tok.Bea = (await call('POST', '/auth/login', null, { email: `bea${stamp}@example.com`, password: 'Fresh-pass-77x' })).data.accessToken
    owner = (await call('POST', '/auth/login', null, { email, password: 'Correct-horse-1' })).data.accessToken

    // ── A. grievances
    const g1 = await call('POST', '/grievances', tok.Mary, { category: 'Harassment', subject: 'Treated badly', description: 'Hana has been rude to me repeatedly.', aboutEmployeeId: ids.Hana })
    check(g1.status === 201, `Mary raises a case about Hana (${short(g1)})`)
    check((await call('POST', '/grievances', tok.Mary, { category: 'Other', subject: 'Nobody', description: 'About nobody real here', aboutEmployeeId: crypto.randomUUID() })).status === 404, 'naming someone who does not exist is refused')
    const qHugo = (await call('GET', '/grievances', tok.Hugo)).data
    check(qHugo.some((c) => c.id === g1.data.id), 'Hugo (HR) sees the case')
    check(!(await call('GET', '/grievances', tok.Hana)).data.some((c) => c.id === g1.data.id), 'Hana, who it is about, does not see it in her queue')
    check((await call('GET', `/grievances/${g1.data.id}`, tok.Hana)).status === 404, '... cannot open it ...')
    check((await call('POST', `/grievances/${g1.data.id}/messages`, tok.Hana, { body: 'I will handle this' })).status === 404, '... and cannot reply to it')
    const gv = await call('GET', `/grievances/${g1.data.id}`, tok.Hugo)
    check(gv.data.aboutName === 'Hana T', `Hugo sees who it is about (${gv.data?.aboutName})`)
    const asg = await call('PATCH', `/grievances/${g1.data.id}`, tok.Hugo, { assignedToUserId: (await db.collection('users').findOne({ tenantId, email: `hana${stamp}@example.com` }))._id })
    check(asg.status === 400, `the case cannot be given to the person it is about (${short(asg)})`)
    // HR business partner: only people in their departments; anonymous cases are for company-wide HR
    const g2 = await call('POST', '/grievances', tok.Sam, { category: 'Facilities', subject: 'Cold office', description: 'The sales office is too cold in winter.' })
    const g3 = await call('POST', '/grievances', tok.Paul, { category: 'Facilities', subject: 'Loud printer', description: 'The printer by my desk is very loud.' })
    const g4 = await call('POST', '/grievances', tok.Mary, { category: 'Other', subject: 'Anonymous matter', description: 'Something I do not want to sign.', anonymous: true })
    const qBea = (await call('GET', '/grievances', tok.Bea)).data.map((c) => c.id)
    check(qBea.includes(g2.data.id) && !qBea.includes(g3.data.id) && !qBea.includes(g1.data.id) && !qBea.includes(g4.data.id), `Bea sees only the Sales case (${qBea.length} cases)`)
    check((await call('GET', `/grievances/${g3.data.id}`, tok.Bea)).status === 404, '... and cannot open one from another department')
    const qAll = (await call('GET', '/grievances', tok.Hugo)).data.map((c) => c.id)
    check([g2, g3, g4].every((g) => qAll.includes(g.data.id)), 'company-wide HR sees all the others, including the anonymous one')
    // closing and reopening
    check((await call('PATCH', `/grievances/${g3.data.id}`, tok.Hugo, { status: 'closed', resolution: 'Printer moved' })).status === 200, 'Hugo closes a case')
    const re0 = await call('PATCH', `/grievances/${g3.data.id}`, tok.Hugo, { status: 'open' })
    check(re0.status === 400 && /why/i.test(re0.body.message), `reopening without a reason is refused (${short(re0)})`)
    check((await call('PATCH', `/grievances/${g3.data.id}`, tok.Hugo, { status: 'open', reopenReason: 'The printer is back at the old desk' })).status === 200, 'with a reason it reopens')
    const g3v = (await call('GET', `/grievances/${g3.data.id}`, tok.Hugo)).data
    check(g3v.messages.some((m) => m.internal && /Reopened: The printer/.test(m.body)), 'the reason is kept as an internal note for the other HR admins')
    const exp = await call('GET', `/privacy/export/${ids.Mary}`, tok.Mary).catch(() => null)
    check(!exp || exp.status !== 200 || (exp.data?.grievancesRaised?.some((g) => g.ticket === g1.data.ticketNo) && !JSON.stringify(exp.data).includes('Anonymous matter')), 'the data export lists named cases only')

    // ── B. announcements: typo or new version
    const an = await call('POST', '/announcements', owner, { title: 'Safety rules', body: 'Wear a helmet on the factory floor at all times. Gloves are needed near the machines.', requiresAck: true })
    const aid = an.data.id
    check((await call('POST', `/announcements/${aid}/read`, tok.Mary, { acknowledge: true })).status === 200, 'Mary acknowledges it')
    const typo = await call('PATCH', `/announcements/${aid}`, owner, { body: 'Wear a helmet on the factory floor at all times. Gloves are needed near the machinery.' })
    check(typo.status === 200 && typo.data.revised === false, `a typo-sized fix is quiet (${short(typo)})`)
    check((await call('GET', '/announcements', tok.Mary)).data.find((a) => a.id === aid).acknowledged === true, '... and Mary stays acknowledged')
    const big = await call('PATCH', `/announcements/${aid}`, owner, { body: 'New rule: nobody enters the factory floor without a safety induction, a helmet, gloves, boots and eye protection, and a signed permit.' })
    check(big.status === 200 && big.data.revised === true, 'a real change is a new version')
    check((await call('GET', '/announcements', tok.Mary)).data.find((a) => a.id === aid).acknowledged === false, '... everyone must acknowledge again')
    await call('POST', `/announcements/${aid}/read`, tok.Mary, { acknowledge: true })
    const aud = await call('PATCH', `/announcements/${aid}`, owner, { departmentIds: [sales] })
    check(aud.status === 200 && aud.data.revised === true, 'changing who sees it is also a new version')
    check((await db.collection('audit_logs').countDocuments({ tenantId, action: 'ANNOUNCEMENT_REVISED', entityId: aid })) === 2, 'new versions are audited with the old text kept')

    // ── C. holidays
    const Y = new Date().getUTCFullYear() + 1
    const cal = await call('POST', '/holidays/calendars', owner, { name: `Holidays ${Y}`, year: Y, holidays: [] })
    check(cal.status === 201 || cal.status === 200, `a calendar (${short(cal)})`)
    const dup = await call('POST', '/holidays/calendars', owner, { name: `Again ${Y}`, year: Y, holidays: [] })
    check(dup.status === 409 && dup.body.code === 'CALENDAR_EXISTS', `a second calendar for the same year and place is refused (${short(dup)})`)
    const d = (m, day) => `${Y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    // find a Tuesday in March of year Y
    let tue = new Date(`${Y}-03-01T00:00:00Z`); while (tue.getUTCDay() !== 2) tue = new Date(tue.getTime() + 86400000)
    const mon = new Date(tue.getTime() - 86400000), wed = new Date(tue.getTime() + 86400000)
    const lt = crypto.randomUUID()
    await db.collection('leave_types').insertOne({ _id: lt, tenantId, name: 'Annual leave', code: 'AL', isPaid: true, active: true, createdAt: new Date(), updatedAt: new Date() })
    const lr = crypto.randomUUID()
    await db.collection('leave_requests').insertOne({ _id: lr, employeeId: ids.Mary, leaveTypeId: lt, startDate: mon, endDate: wed, totalDays: 3, lwpDays: 0, shortfallDays: 0, status: 'approved', reason: 'Trip', createdAt: new Date(), updatedAt: new Date() })
    await db.collection('leave_balances').insertOne({ _id: crypto.randomUUID(), employeeId: ids.Mary, leaveTypeId: lt, year: Y, balanceDays: 21, usedDays: 3, pendingDays: 0, encashedDays: 0, lapsedDays: 0, createdAt: new Date(), updatedAt: new Date() })
    // a past day: marked absent by the night job
    let past = new Date(); past.setUTCDate(past.getUTCDate() - 3); while ([0, 6].includes(past.getUTCDay())) past.setUTCDate(past.getUTCDate() - 1)
    past.setUTCHours(0, 0, 0, 0)
    const pastCal = await call('POST', '/holidays/calendars', owner, { name: `Holidays ${past.getUTCFullYear()}`, year: past.getUTCFullYear(), holidays: [] })
    const ar = crypto.randomUUID()
    await db.collection('attendance_records').insertOne({ _id: ar, employeeId: ids.Paul, date: past, status: 'absent', source: 'system', isLocked: false, createdAt: new Date(), updatedAt: new Date() })
    const manual = crypto.randomUUID()
    await db.collection('attendance_records').insertOne({ _id: manual, employeeId: ids.Mary, date: past, status: 'absent', source: 'manual', isLocked: false, createdAt: new Date(), updatedAt: new Date() })
    const addPast = await call('POST', `/holidays/calendars/${pastCal.data.id}/holidays`, owner, { holidays: [{ name: 'Missed holiday', date: ymd(past) }] })
    check(addPast.status === 201 || addPast.status === 200, `a past holiday is added (${short(addPast)})`)
    check(!(await db.collection('attendance_records').findOne({ _id: ar })), 'the "absent" mark the night job made on that day is removed')
    check(!!(await db.collection('attendance_records').findOne({ _id: manual })), '... but an absence somebody entered by hand stays')
    // leave recount
    const add = await call('POST', `/holidays/calendars/${cal.data.id}/holidays`, owner, { holidays: [{ name: 'Founders day', date: ymd(tue) }] })
    check(add.status === 201 || add.status === 200, `a future holiday is added (${short(add)})`)
    const req = await db.collection('leave_requests').findOne({ _id: lr })
    check(req.totalDays === 2, `Mary's approved leave is recounted: 3 days becomes 2 (${req.totalDays})`)
    check((await db.collection('leave_balances').findOne({ employeeId: ids.Mary, leaveTypeId: lt })).usedDays === 2, '... and the day goes back to her balance')
    check((await db.collection('notifications').countDocuments({ tenantId, type: 'leave.recounted' })) === 1, 'she is told')
    // locked period
    const lockedDay = new Date(`${Y}-06-15T00:00:00Z`)
    await db.collection('payroll_cycles').insertOne({ _id: crypto.randomUUID(), tenantId, status: 'review', payPeriodStart: new Date(`${Y}-06-01T00:00:00Z`), payPeriodEnd: new Date(`${Y}-06-30T00:00:00Z`), attendanceLockedAt: new Date(), createdAt: new Date(), updatedAt: new Date() })
    const lk = await call('POST', `/holidays/calendars/${cal.data.id}/holidays`, owner, { holidays: [{ name: 'Locked day', date: ymd(lockedDay) }] })
    check(lk.status === 409 && lk.body.code === 'HOLIDAY_PERIOD_LOCKED', `a holiday inside a locked payroll period is refused (${short(lk)})`)
    // optional picks that go stale
    const opt = await call('POST', `/holidays/calendars/${cal.data.id}/holidays`, owner, { holidays: [{ name: 'Optional feast', date: ymd(new Date(`${Y}-09-10T00:00:00Z`)), isOptional: true }] })
    const optId = (await call('GET', `/holidays?year=${Y}`, owner)).data.calendars.flatMap((c) => c.holidays).find((h) => h.name === 'Optional feast')?.id
    await call('PUT', `/holidays/optional/calendars/${cal.data.id}/quota`, owner, { quota: 2 })
    check((await call('POST', '/holidays/optional/picks', tok.Paul, { holidayId: optId })).status === 201, 'Paul picks an optional holiday')
    check((await call('PATCH', `/holidays/${optId}`, owner, { isOptional: false })).status === 200, 'HR makes it a normal holiday')
    check((await db.collection('optional_holiday_picks').countDocuments({ tenantId, holidayId: optId })) === 0, 'the picks on it are cleared')

    // ── D. policies
    const crit = await call('POST', '/policies', owner, { title: 'Data rules', category: 'Compliance', body: 'Protect personal data at all times.', requiresAcceptance: true, acceptWithinDays: 1, critical: true })
    await call('POST', `/policies/${crit.data.id}/publish`, owner, {})
    const blocked = await call('GET', '/employees', tok.Paul)
    check(blocked.status === 403 && blocked.body.code === 'POLICY_ACCEPTANCE_REQUIRED', `a person with a critical policy waiting is blocked (${short(blocked)})`)
    check((await call('GET', '/grievances/mine', tok.Paul)).status === 200, '... but can still open their grievances')
    check((await call('POST', '/grievances', tok.Paul, { category: 'Policy violation', subject: 'About the new rule', description: 'I do not understand the new data rule.' })).status === 201, '... and raise one')
    check((await call('GET', '/policiesx', tok.Paul)).status !== 200, 'a similar-looking path is not open (exact path matching)')
    for (const t of [tok.Paul, tok.Mary, tok.Sam, tok.Sue, tok.Bea, tok.Hugo, tok.Hana, tok.Syd, owner]) await call('POST', `/policies/${crit.data.id}/accept`, t, {})
    const q = await call('POST', '/policies/queries', tok.Mary, { question: 'Can I keep client names on my own phone?' })
    check(q.status === 201, 'Mary asks a policy question')
    check((await call('GET', '/policies/queries?scope=all', tok.Syd)).data?.some((x) => x.id === q.data.id), 'a System admin sees every question')
    check((await call('POST', `/policies/queries/${q.data.id}/answer`, tok.Syd, { answer: 'No, keep them on company devices.' })).status === 200, '... and can answer it')
    check(!((await call('GET', '/policies/queries?scope=all', tok.Bea)).data ?? []).some((x) => x.id === q.data.id), 'an HR business partner for Sales does not see a question from someone outside Sales')

    // ── E. community
    const sp = await call('POST', '/forums/spaces', owner, { name: 'Sales floor', description: 'Sales team', kind: 'department', orgUnitId: sales })
    check(sp.status === 201 || sp.status === 200, `a department space (${short(sp)})`)
    const th = await call('POST', '/forums/threads', tok.Sam, { spaceId: sp.data.id, title: 'Quarter targets', body: 'Let us talk about the targets.', mentions: [ids.Mary, ids.Sue] })
    check(th.status === 200 || th.status === 201, `Sam posts with two mentions (${short(th)})`)
    const mentioned = async (empName) => db.collection('notifications').countDocuments({ tenantId, type: 'forum.mention', userId: (await db.collection('users').findOne({ tenantId, email: `${empName.toLowerCase()}${stamp}@example.com` }))._id })
    check((await mentioned('Mary')) === 0, 'Mary, who cannot see the space, is not told she was mentioned')
    check((await mentioned('Sue')) === 1, 'Sue, who can, is')
    check((await call('POST', '/forums/reports', tok.Mary, { targetType: 'thread', targetId: th.data.id, reason: 'Looks wrong to me' })).status === 404, 'Mary cannot report a thread she cannot see')
    const rep = await call('POST', '/forums/reports', tok.Sue, { targetType: 'thread', targetId: th.data.id, reason: 'Not appropriate' })
    check(rep.status === 201 || rep.status === 200, 'Sue can report it')
    await call('POST', '/forums/reports', tok.Sue, { targetType: 'thread', targetId: th.data.id, reason: 'Not appropriate' })
    check((await db.collection('forum_reports').countDocuments({ tenantId, reporterUserId: (await db.collection('users').findOne({ tenantId, email: `sue${stamp}@example.com` }))._id })) === 1, 'reporting the same thing twice makes one report')
    // own posts: 15 minutes
    check((await call('PATCH', `/forums/threads/${th.data.id}`, tok.Sam, { body: 'Let us talk about the targets for this quarter.' })).status === 200, 'Sam fixes his own post')
    check((await call('PATCH', `/forums/threads/${th.data.id}`, tok.Sue, { body: 'Hacked' })).status === 404, 'nobody else can')
    const cm = await call('POST', `/forums/threads/${th.data.id}/comments`, tok.Sue, { body: 'Good idea' })
    check((await call('DELETE', `/forums/threads/${th.data.id}`, tok.Sam)).status === 409, 'a post others have replied to cannot be withdrawn')
    check((await call('DELETE', `/forums/comments/${cm.data.id}`, tok.Sue)).status === 200, 'Sue withdraws her own reply')
    await db.collection('forum_threads').updateOne({ _id: th.data.id }, { $set: { createdAt: new Date(Date.now() - 20 * 60_000) } })
    const late = await call('PATCH', `/forums/threads/${th.data.id}`, tok.Sam, { body: 'Too late now' })
    check(late.status === 403 && late.body.code === 'EDIT_WINDOW_CLOSED', `after 15 minutes it can no longer be changed (${short(late)})`)
    // kudos limit
    let last
    for (let i = 0; i < 6; i++) last = await call('POST', '/forums/kudos', tok.Mary, { toEmployeeId: ids.Paul, badge: 'teamwork', message: `Thanks number ${i + 1}` })
    check(last.status === 429 && last.body.code === 'KUDOS_LIMIT', `the sixth kudos in a month is refused (${short(last)})`)

    // ── F. files on a grievance, retention, policy exceptions
    const upload = async (path, token, fields, name = 'proof.pdf', type = 'application/pdf', bytes = Buffer.from('%PDF-1.4 test')) => {
      const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.append(k, v); fd.append('file', new Blob([bytes], { type }), name)
      const r = await fetch(API + path, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd }); const t = await r.text(); let j; try { j = JSON.parse(t) } catch { j = {} } return { status: r.status, data: j.data, body: j }
    }
    const up1 = await upload(`/grievances/${g2.data.id}/attachments`, tok.Sam, {})
    check(up1.status === 201, `Sam adds a PDF to his case (${up1.status} ${JSON.stringify(up1.body).slice(0, 100)})`)
    check((await upload(`/grievances/${g2.data.id}/attachments`, tok.Sam, {}, 'x.exe', 'application/x-msdownload')).status === 400, 'an unsupported file type is refused')
    check((await upload(`/grievances/${g2.data.id}/attachments`, tok.Paul, {})).status === 404, 'someone else cannot add files to his case')
    check((await call('GET', `/grievances/${g2.data.id}`, tok.Bea)).data.attachments.length === 1, 'the HR business partner for Sales sees the file listed')
    check((await call('GET', `/grievances/${g2.data.id}/attachments/${up1.data.id}`, tok.Bea)).status === 200, '... and can open it')
    check((await call('GET', `/grievances/${g2.data.id}/attachments/${up1.data.id}`, tok.Paul)).status === 404, 'a stranger cannot')
    check((await call('GET', `/grievances/${g1.data.id}/attachments/${up1.data.id}`, tok.Hana)).status === 404, 'the person a case is about cannot open its files')
    // anonymous: by case key
    const ag = await call('POST', '/grievances', tok.Mary, { category: 'Other', subject: 'Anonymous with proof', description: 'I have a document to show.', anonymous: true })
    const aUp = await upload('/grievances/anonymous/attachments', tok.Mary, { caseKey: ag.data.caseKey })
    check(aUp.status === 201, 'an anonymous raiser adds a file with the case key')
    check((await upload('/grievances/anonymous/attachments', tok.Paul, { caseKey: 'WRONG-KEY-1234567' })).status === 404, 'a wrong key adds nothing')
    const aUrl = await call('POST', '/grievances/anonymous/attachments/url', tok.Mary, { caseKey: ag.data.caseKey, attachmentId: aUp.data.id })
    check(aUrl.status === 200 && aUrl.data.url, 'and opens it again with the key')
    for (let i = 0; i < 4; i++) await upload(`/grievances/${g2.data.id}/attachments`, tok.Sam, {})
    check((await upload(`/grievances/${g2.data.id}/attachments`, tok.Sam, {})).status === 409, 'a case holds 5 files')
    // retention
    check((await call('GET', '/grievances/settings', tok.Hugo)).data.retentionYears === 7, 'closed cases are kept 7 years unless changed')
    check((await call('PUT', '/grievances/settings', tok.Hugo, { retentionYears: 3 })).status === 403, 'only a System admin changes it')
    check((await call('PUT', '/grievances/settings', owner, { retentionYears: 0 })).status === 400, 'zero is refused')
    const old = await call('POST', '/grievances', tok.Paul, { category: 'Facilities', subject: 'Old matter', description: 'This was settled a long time ago.' })
    await call('PATCH', `/grievances/${old.data.id}`, tok.Hugo, { status: 'closed', resolution: 'Settled' })
    await db.collection('grievances').updateOne({ _id: old.data.id }, { $set: { resolvedAt: new Date(Date.now() - 8 * 365 * 86400000) } })
    const fresh = await call('POST', '/grievances', tok.Paul, { category: 'Facilities', subject: 'Recent matter', description: 'This was settled last month.' })
    await call('PATCH', `/grievances/${fresh.data.id}`, tok.Hugo, { status: 'closed', resolution: 'Settled' })
    const purge = await call('POST', '/system/jobs/grievance-retention/run', owner)
    check(purge.status === 200 && (purge.data?.[tenantId] ?? purge.data) >= 1, `the daily job runs (${short(purge)} ${JSON.stringify(purge.data)})`)
    check(!(await db.collection('grievances').findOne({ _id: old.data.id })) && !!(await db.collection('grievances').findOne({ _id: fresh.data.id })), 'a case closed 8 years ago is deleted, a recent one stays')
    check((await db.collection('grievance_messages').countDocuments({ grievanceId: old.data.id })) === 0, '... with its messages')
    check(!!(await db.collection('audit_logs').findOne({ tenantId, action: 'GRIEVANCES_PURGED' })), 'the deletion is audited (counts only)')
    // policy exceptions: a week's warning, then expired
    const ex = (end, extra = {}) => ({ _id: crypto.randomUUID(), tenantId, policyId: crit.data.id, employeeId: ids.Mary, request: 'Work from home', reason: 'Illness', status: 'approved', startDate: new Date(Date.now() - 20 * 86400000), endDate: end, createdAt: new Date(), ...extra })
    const ended = ex(new Date(Date.now() - 2 * 86400000)), ending = ex(new Date(Date.now() + 3 * 86400000)), later = ex(new Date(Date.now() + 40 * 86400000))
    ended.endDate.setUTCHours(0, 0, 0, 0); ending.endDate.setUTCHours(0, 0, 0, 0); later.endDate.setUTCHours(0, 0, 0, 0)
    await db.collection('policy_exceptions').insertMany([ended, ending, later])
    check((await call('GET', '/policies/exceptions?scope=all', tok.Syd)).data.find((x) => x._id === ending._id || x.id === ending._id)?.inForce === true, 'an approved exception inside its dates shows as in force')
    await call('POST', '/system/jobs/policy-exception-expiry/run', owner)
    check((await db.collection('policy_exceptions').findOne({ _id: ended._id })).status === 'expired', 'an exception that ended is marked expired')
    check((await db.collection('policy_exceptions').findOne({ _id: ending._id })).status === 'approved' && (await db.collection('policy_exceptions').findOne({ _id: later._id })).status === 'approved', 'the others stay in force')
    const warns = () => db.collection('notifications').countDocuments({ tenantId, type: 'policy.exception.ending', entityId: ending._id })
    const w1 = await warns()
    check(w1 >= 1, `Mary and HR are warned a week ahead (${w1})`)
    await call('POST', '/system/jobs/policy-exception-expiry/run', owner)
    check((await warns()) === w1, 'the warning is sent once')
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
