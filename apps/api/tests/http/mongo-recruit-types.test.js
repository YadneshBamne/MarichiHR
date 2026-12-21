// Recruitment types (new post, replacement, temporary cover, internal transfer, seasonal, project), the job markup for Google and the job feed.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-recruit-types.test.js
process.env.STORAGE_PROVIDER = 'memory'
const mongoose = require('mongoose')
const ORIGIN = process.env.API || 'http://localhost:4200'
const API = ORIGIN + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text, headers: res.headers }
}
const short = (r) => `${r.status} ${String(r.body?.message ?? '').slice(0, 110)}`

;(async () => {
  const stamp = Date.now()
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Types Co ${stamp}`, fullName: 'Olga Owner', email: `rt${stamp}@example.com`, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken, slug = su.data.workspace
    await call('PUT', '/company/plan', owner, { plan: 'growth', addons: ['recruitment'] })
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const emp = (await call('POST', '/employees', owner, { firstName: 'Ellen', lastName: 'Banda', workEmail: `ellen${stamp}@example.com`, orgUnitId: unit, hireDate: '2024-01-01', employmentType: 'full_time' })).data.employee.id
    const open = (o) => call('POST', '/recruitment/openings', owner, { title: 'Cashier', description: 'x', orgUnitId: unit, openings: 1, ...o })

    check((await open({ reason: 'replacement' })).status === 400, 'a replacement must name who it replaces')
    check((await open({ reason: 'temporary_cover' })).status === 400, 'a temporary cover must name who is covered')
    const rep = await open({ reason: 'replacement', replacesEmployeeId: emp })
    check(rep.status === 201 && rep.data.reason === 'replacement' && rep.data.replacesEmployeeId === emp, `a replacement names Ellen (${short(rep)})`)
    const cover = await open({ title: 'Cover Cashier', reason: 'temporary_cover', replacesEmployeeId: emp })
    check(cover.status === 201 && cover.data.reason === 'temporary_cover', 'a temporary cover names the person away')
    const seasonal = await open({ title: 'Harvest Hand', reason: 'seasonal', replacesEmployeeId: emp })
    check(seasonal.status === 201 && seasonal.data.replacesEmployeeId == null, 'a seasonal post keeps no named person even if one was sent')
    for (const r of ['new_post', 'internal_transfer', 'project_contract']) check((await open({ title: r, reason: r })).status === 201, `${r} is accepted`)
    check((await open({ reason: 'made_up' })).status === 400, 'an unknown type is refused')
    const edit = await call('PATCH', `/recruitment/openings/${rep.data.id}`, owner, { reason: 'new_post' })
    check(edit.status === 200 && edit.data.replacesEmployeeId == null, 'changing a replacement to a new post clears the name')

    // careers page: markup, feed, kind shown only for seasonal and the like
    await call('PUT', '/recruitment/careers/settings', owner, { enabled: true, headline: 'Join us', intro: '', applyNote: '', contactEmail: '', showSalary: false })
    const longText = 'About the role\n\nYou will help with the harvest on our farm near Lusaka. Long days, good team, meals included.'
    for (const o of [seasonal, rep]) await call('PUT', `/recruitment/careers/openings/${o.data.id}`, owner, { published: true, publicDescription: longText })
    await call('PATCH', `/recruitment/openings/${rep.data.id}`, owner, { reason: 'replacement', replacesEmployeeId: emp })
    const pub = (p) => call('GET', `/public/careers/${slug}${p}`, null)
    const list = await pub('')
    const kinds = Object.fromEntries((list.data?.openings ?? []).map((o) => [o.title, o.hiringKind]))
    check(kinds['Harvest Hand'] === 'Seasonal', `a seasonal post is labelled for candidates (${JSON.stringify(kinds)})`)
    check(kinds['Cashier'] === null || kinds['Cashier'] === undefined, 'a replacement is never labelled publicly')
    check(!JSON.stringify(list.body).includes(emp) && !/Ellen/.test(JSON.stringify(list.body)), 'and nobody is named')
    const one = await pub(`/openings/${seasonal.data.id}`)
    check(one.data?.jsonLd?.['@type'] === 'JobPosting' && one.data.jsonLd.title === 'Harvest Hand' && one.data.jsonLd.hiringOrganization.name.startsWith('Types Co'), 'a single opening carries Google job markup')
    check(!!one.data?.jsonLd?.datePosted && /careers\//.test(one.data.jsonLd.url), 'with the date posted and its address')
    const feed = await fetch(`${API}/public/careers/${slug}/feed.xml`)
    const xml = await feed.text()
    check(feed.status === 200 && /xml/.test(feed.headers.get('content-type') ?? '') && xml.startsWith('<?xml') && xml.includes('<title><![CDATA[Harvest Hand]]></title>') && xml.includes(`<referencenumber>${seasonal.data.id}</referencenumber>`), 'the job feed lists the published openings')
    check(!xml.includes('Ellen'), 'the feed names nobody')
    await call('PUT', `/recruitment/careers/openings/${seasonal.data.id}`, owner, { published: false })
    check(!(await (await fetch(`${API}/public/careers/${slug}/feed.xml`)).text()).includes('Harvest Hand'), 'an opening taken off the page leaves the feed')
    await call('PUT', '/recruitment/careers/settings', owner, { enabled: false, headline: '', intro: '', applyNote: '', contactEmail: '', showSalary: false })
    check((await fetch(`${API}/public/careers/${slug}/feed.xml`)).status === 404, 'with the careers page off the feed is 404')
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
