// Security fixes on the MongoDB API: refresh tokens are stored as fingerprints, the rate-limit address can't be faked, archiving ends access at once,
// HR business partners see only their own people in the audit log, and the terminal endpoints are limited.
//   API=http://localhost:4300 MONGO_URI=... MONGODB_DB=... node -r dotenv/config tests/http/mongo-security-fixes.test.js
process.env.STORAGE_PROVIDER = 'memory'
const crypto = require('crypto')
const mongoose = require('mongoose')
const API = (process.env.API || 'http://localhost:4200') + '/api/v1'
const ROOT = process.env.API || 'http://localhost:4200'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function call(method, path, token, body, base = API) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data, text }
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')

;(async () => {
  const stamp = Date.now(), email = `sec${stamp}@example.com`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    require('../../dist/mongo-mode')
    const su = await call('POST', '/auth/signup', null, { companyName: `Security ${stamp}`, fullName: 'Olga Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    let owner = su.data.accessToken
    const root = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const unit = async (name) => (await call('POST', '/employees/org-units', owner, { name, type: 'department', parentId: root })).data.id
    const sales = await unit('Sales'), ops = await unit('Operations')
    const mk = async (n, orgUnitId) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'T', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const ids = { Ann: await mk('Ann', sales), Bob: await mk('Bob', ops), Hana: await mk('Hana', sales), Cy: await mk('Cy', ops), Dee: await mk('Dee', ops) }
    const login = async (n, roles, extra = {}) => {
      const g = await call('PUT', `/employees/${ids[n]}/access`, owner, { roles, password: 'generate', loginEnabled: true, ...extra })
      const l = await call('POST', '/auth/login', null, { email: `${n.toLowerCase()}${stamp}@example.com`, password: g.data.temporaryPassword })
      const c = await call('POST', '/auth/change-password', l.data.accessToken, { currentPassword: g.data.temporaryPassword, newPassword: 'Fresh-pass-77x' })
      return c.data
    }
    owner = (await call('POST', '/auth/login', null, { email, password: 'Correct-horse-1' })).data.accessToken

    // ── A. refresh tokens are kept as fingerprints
    const cy = await login('Cy', ['employee'])
    check(!!cy.refreshToken && cy.refreshToken.length === 128, 'a refresh token is 128 characters as before')
    const stored = await db.collection('refresh_tokens').find({ userId: (await db.collection('users').findOne({ tenantId, email: `cy${stamp}@example.com` }))._id }).toArray()
    check(stored.length > 0 && stored.every((t) => /^[0-9a-f]{64}$/.test(t.token)), 'the database holds 64-character fingerprints only')
    check(!stored.some((t) => t.token === cy.refreshToken) && stored.some((t) => t.token === sha(cy.refreshToken)), 'the real token is nowhere in the database, its fingerprint is')
    const rf = await call('POST', '/auth/refresh', null, { refreshToken: cy.refreshToken })
    check(rf.status === 200 && rf.data.refreshToken && rf.data.refreshToken !== cy.refreshToken, 'a refresh still works and rotates the token')
    check((await call('POST', '/auth/refresh', null, { refreshToken: sha(cy.refreshToken) })).status === 401, 'the fingerprint itself is not a working token')
    // an old, plain token saved before this change is converted, and keeps working
    const dee = await login('Dee', ['employee'])
    const deeUser = await db.collection('users').findOne({ tenantId, email: `dee${stamp}@example.com` })
    const legacy = crypto.randomBytes(64).toString('hex')
    await db.collection('refresh_tokens').insertOne({ _id: crypto.randomUUID(), userId: String(deeUser._id), token: legacy, expiresAt: new Date(Date.now() + 86400000), createdAt: new Date() })
    const n = await require('../../dist/modules/auth/auth.mongo').hashStoredRefreshTokens()
    check(n >= 1 && !(await db.collection('refresh_tokens').findOne({ token: legacy })) && !!(await db.collection('refresh_tokens').findOne({ token: sha(legacy) })), `an old plain token is converted (${n})`)
    check((await call('POST', '/auth/refresh', null, { refreshToken: legacy })).status === 200, '... and the person is not signed out')
    check((await require('../../dist/modules/auth/auth.mongo').hashStoredRefreshTokens()) === 0, 'running the conversion again changes nothing')
    await call('POST', '/auth/logout', null, { refreshToken: dee.refreshToken })
    check((await call('POST', '/auth/refresh', null, { refreshToken: dee.refreshToken })).status === 401, 'logout still ends a session')

    // ── B. the address used for rate limits can't be faked
    const { clientIp } = require('../../dist/shared/utils/clientIp')
    const req = (h) => ({ headers: h, ip: '10.1.1.1' })
    const oldEnv = [process.env.NODE_ENV, process.env.TRUST_CF_CONNECTING_IP]
    process.env.NODE_ENV = 'production'; delete process.env.TRUST_CF_CONNECTING_IP
    check(clientIp(req({ 'cf-connecting-ip': '6.6.6.6' })) === '10.1.1.1', 'a made-up CF-Connecting-IP header is ignored')
    process.env.TRUST_CF_CONNECTING_IP = 'true'
    check(clientIp(req({ 'cf-connecting-ip': '6.6.6.6' })) === '6.6.6.6', 'it is believed only when the host says it sits behind Cloudflare')
    process.env.NODE_ENV = oldEnv[0] ?? ''; if (oldEnv[1] === undefined) delete process.env.TRUST_CF_CONNECTING_IP; else process.env.TRUST_CF_CONNECTING_IP = oldEnv[1]

    // ── C. archiving ends access at once
    const bobTok = await login('Bob', ['employee'])
    check((await call('GET', '/auth/me', bobTok.accessToken)).status === 200, 'Bob can use his access token')
    await wait(1300) // tokens are stamped in whole seconds
    check((await call('POST', `/employees/${ids.Bob}/archive`, owner, { reason: 'Left the company' })).status === 200, 'Bob is archived')
    const after = await call('GET', '/auth/me', bobTok.accessToken)
    check(after.status === 401, `his access token stops working at once (${after.status})`)
    check((await call('POST', '/auth/refresh', null, { refreshToken: bobTok.refreshToken })).status === 401, 'and so does his refresh token')

    // ── D. an HR business partner reads only their own people in the audit log
    const hana = await login('Hana', ['hr_admin'], { hrScopeUnitIds: [sales] })
    await call('PATCH', `/employees/${ids.Ann}`, owner, { mobileWork: '+260971000111' })
    await call('PATCH', `/employees/${ids.Cy}`, owner, { mobileWork: '+260971000222' })
    await call('PUT', '/company/profile', owner, { name: `Security ${stamp} Ltd` }).catch(() => null)
    const all = await call('GET', '/audit?limit=100', owner)
    const mine = await call('GET', '/audit?limit=100', hana.accessToken)
    check(all.status === 200 && all.data.items.length > mine.data.items.length && mine.data.items.length >= 1, `the owner reads everything (${all.data.items.length}), the partner less (${mine.data.items.length})`)
    check(mine.data.items.every((r) => r.entityType === 'employee' && [ids.Ann, ids.Hana].includes(r.entityId)), 'the partner sees only entries about people in Sales (Ann, and the partner herself)')
    check(!mine.data.items.some((r) => r.entityId === ids.Cy), 'nothing about Cy in Operations')
    const fac = await call('GET', '/audit/facets', hana.accessToken)
    check(fac.status === 200 && fac.data.entityTypes.every((t) => t === 'employee'), 'the filter lists show only what they may see')
    check((await call('GET', '/audit/verify', hana.accessToken)).status === 403, 'the seal check is for company-wide roles only')
    check((await call('GET', '/audit/verify', owner)).status === 200, '... the owner can run it')
    const exp = await call('GET', '/audit/export', hana.accessToken)
    check(exp.status === 200 && !/Cy|Operations/.test(exp.text.replace(/Security/g, '')), 'the export is limited the same way')
    const plain = await login('Dee', ['hr_admin']) // an HR admin with no departments set is company-wide
    check((await call('GET', '/audit?limit=100', plain.accessToken)).data.items.length >= all.data.items.length - 2, 'an HR admin without departments still sees everything')

    // ── E. the terminal endpoints are limited
    const limits = require('../../dist/modules/devices/device-limits').LIMITS
    const sn = `ZZ${stamp}`
    let first = null, blocked = 0
    for (let i = 0; i < limits.failuresPerIp + 6; i++) {
      const r = await fetch(`${ROOT}/iclock/getrequest?SN=${sn}${i}`)
      if (i === 0) first = r.status
      if (r.status === 429) blocked++
    }
    check(first === 403, `an unknown terminal is refused first (${first})`)
    check(blocked >= 1, `after ${limits.failuresPerIp} unknown terminals in a minute the address is slowed down (${blocked} refused with 429)`)
    const hik = await fetch(`${ROOT}/hik/NOPE/token`, { method: 'POST', body: 'x' })
    check(hik.status === 429, `the same address is slowed on the Hikvision route too (${hik.status})`)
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
