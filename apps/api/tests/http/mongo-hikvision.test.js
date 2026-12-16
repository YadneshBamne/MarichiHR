// Hikvision face terminals on the MongoDB API: events posted to /hik/<serial>/<token> (JSON, XML, multipart with a photo) become attendance.
// The terminal is simulated. Run with the MongoDB API up:
//   API=http://localhost:4300 DOTENV_CONFIG_PATH=.env node -r dotenv/config tests/http/mongo-hikvision.test.js
// Do not run it in the first three hours after local midnight (punches a few hours back lock "today").
const mongoose = require('mongoose')
const ROOT = process.env.API || 'http://localhost:4200'
const API = ROOT + '/api/v1'
let passed = 0, failed = 0
const check = (ok, msg) => { ok ? passed++ : (failed++, console.log('✗', msg)) }
async function call(method, path, token, body) {
  const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text(); let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: res.status, body: json, data: json.data }
}
const post = async (path, body, type) => { const r = await fetch(ROOT + path, { method: 'POST', headers: { 'Content-Type': type }, body }); return { status: r.status, text: await r.text() } }
const evJson = (pin, d, status) => JSON.stringify({ ipAddress: '10.0.0.9', dateTime: d.toISOString().replace('.000Z', '+00:00'), eventType: 'AccessControllerEvent', AccessControllerEvent: { majorEventType: 5, subEventType: 75, ...(pin && { employeeNoString: pin }), ...(status && { attendanceStatus: status }) } })

;(async () => {
  const stamp = Date.now(), email = `hik${stamp}@example.com`, SN = `HIK${stamp}`
  let tenantId
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGODB_DB })
  const db = mongoose.connection.db
  try {
    const su = await call('POST', '/auth/signup', null, { companyName: `Hik Test ${stamp}`, fullName: 'Hana Owner', email, password: 'Correct-horse-1' })
    tenantId = su.data.user.tenant.id
    const owner = su.data.accessToken
    check((await call('PUT', '/company/plan', owner, { plan: 'enterprise', addons: ['biometricDevices'] })).status === 200, 'add-on on')
    const unit = (await call('GET', '/employees/org-units/tree', owner)).data[0].id
    const mk = async (n) => (await call('POST', '/employees', owner, { firstName: n, lastName: 'Tester', workEmail: `${n.toLowerCase()}${stamp}@example.com`, orgUnitId: unit, hireDate: '2025-01-01', employmentType: 'full_time' })).data.employee.id
    const mary = await mk('Mary'), paul = await mk('Paul')
    check((await call('PUT', `/devices/people/${mary}`, owner, { pin: '7' })).status === 200, 'Mary has terminal ID 7')
    check((await call('PUT', `/devices/people/${paul}`, owner, { pin: '8' })).status === 200, 'Paul has terminal ID 8')
    const dev = await call('POST', '/devices', owner, { name: 'Front door face', serial: SN })
    check(dev.status === 201 && /^\/hik\/[^/]+\/[0-9a-f]{24}$/.test(dev.data.hikvisionPath), 'the terminal is registered and HR is shown its address')
    const path = dev.data.hikvisionPath
    const ago = (m) => new Date(Math.floor((Date.now() - m * 60000) / 1000) * 1000)
    const recs = (id) => db.collection('attendance_records').find({ employeeId: id }).toArray()

    // ═════ who may post ═════
    check((await post(path.replace(/.$/, (c) => (c === '0' ? '1' : '0')), evJson('7', ago(30)), 'application/json')).status === 403, 'a wrong token is refused')
    check((await post(`/hik/NOSUCH123/${path.split('/')[3]}`, evJson('7', ago(30)), 'application/json')).status === 403, 'an unregistered serial is refused')

    // ═════ JSON event → clock-in; heartbeat and stranger ignored ═════
    check((await post(path, evJson('7', ago(30)), 'application/json')).status === 200, 'JSON event accepted')
    const r1 = await recs(mary)
    check(r1.length === 1 && r1[0].checkInTime && !r1[0].checkOutTime, 'Mary is clocked in from the terminal')
    check((await post(path, JSON.stringify({ eventType: 'videoloss', eventState: 'inactive', dateTime: ago(1).toISOString() }), 'application/json')).status === 200, 'a heartbeat is answered 200')
    check((await post(path, evJson(null, ago(25)), 'application/json')).status === 200, 'an unknown face (no ID) is answered 200')
    check((await db.collection('device_punches').countDocuments({ tenantId })) === 1, 'heartbeat and stranger stored nothing')

    // ═════ the same event twice is one punch; a second tap inside a minute is a duplicate tap ═════
    await post(path, evJson('7', ago(30)), 'application/json')
    check((await db.collection('device_punches').countDocuments({ tenantId })) === 1, 'a resent event is stored once')
    await post(path, evJson('7', new Date(ago(30).getTime() + 20000)), 'application/json')
    check((await db.collection('device_punches').findOne({ tenantId, status: 'duplicate_tap' })) != null, 'a tap within a minute is a duplicate tap')

    // ═════ check-out key (XML) ═════
    const xml = `<?xml version="1.0"?><EventNotificationAlert><eventType>AccessControllerEvent</eventType><dateTime>${ago(10).toISOString().replace('.000Z', '+00:00')}</dateTime><AccessControllerEvent><majorEventType>5</majorEventType><employeeNoString>7</employeeNoString><attendanceStatus>checkOut</attendanceStatus></AccessControllerEvent></EventNotificationAlert>`
    check((await post(path, xml, 'application/xml')).status === 200, 'XML event accepted')
    const r2 = await recs(mary)
    check(r2.length === 1 && !!r2[0].checkOutTime, 'the check-out status clocks Mary out')

    // ═════ multipart with a photo ═════
    const body = Buffer.concat([Buffer.from(`--BND\r\nContent-Disposition: form-data; name="event_log"\r\nContent-Type: application/json\r\n\r\n${evJson('8', ago(20))}\r\n--BND\r\nContent-Disposition: form-data; name="Picture"; filename="face.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]), Buffer.from('\r\n--BND--\r\n')])
    check((await post(path, body, 'multipart/form-data; boundary=BND')).status === 200, 'multipart event accepted')
    check((await recs(paul)).length === 1, 'Paul is clocked in from a multipart event')
    check(!JSON.stringify(await db.collection('device_punches').find({ tenantId }).toArray()).includes('JFIF') && (await db.collection('device_punches').countDocuments({ tenantId, pin: '8' })) === 1, 'the photo is not stored')

    // ═════ unknown ID is kept for HR, then applied when the ID is set ═════
    await post(path, evJson('99', ago(15)), 'application/json')
    check((await db.collection('device_punches').findOne({ tenantId, pin: '99' })).status === 'unknown_user', 'an ID nobody has is kept for HR')
    const list = await call('GET', '/devices', owner)
    check(list.data[0].online === true && list.data[0].brand === 'hikvision' && !!list.data[0].lastPunchAt, 'the terminal shows online as Hikvision')

    // ═════ switched off ═════
    await call('PUT', `/devices/${dev.data.id}`, owner, { name: 'Front door face', active: false })
    check((await post(path, evJson('7', ago(5)), 'application/json')).status === 403, 'a switched-off terminal is refused')
  } catch (e) { failed++; console.log('✗ crashed:', e.stack || e) }
  finally {
    if (tenantId) for (const c of ['biometric_devices', 'device_users', 'device_punches', 'attendance_records', 'employees', 'users', 'tenants']) await db.collection(c).deleteMany(c === 'tenants' ? { _id: tenantId } : { tenantId }).catch(() => {})
    await mongoose.disconnect()
  }
  console.log(`Hikvision terminals: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
