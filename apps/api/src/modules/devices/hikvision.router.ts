import express, { Router } from 'express'
import { deviceLimits } from './device-limits'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { applyPunch, deviceBySerial, deviceIndexes, instantOf, serialOf, touch } from './adms.router'

// Hikvision face terminals (MinMoe, DS-K1T34x and the like): the terminal's "HTTP Listening" (ISAPI httpHosts) setting makes it POST every
// event to an address we give it. We read only who (employeeNoString, the ID set for the person on the terminal) and when. The photo that
// can travel with the event is never kept. Same pipeline as the ZKTeco terminals (device_punches, applyPunch), so HR sees one list.
// Terminal address: /hik/<serial>/<token>. The terminal has no login, so the token (derived from the serial and our secret) is the key:
// only a terminal someone registered AND told the token can post. Event layouts follow Hikvision's ISAPI JSON/XML as described in community
// guides, not an official file in hand: check them against the first real terminal (the raw body of the latest event is kept on the device row).
export const hikvisionRouter = Router()
hikvisionRouter.use(deviceLimits('hik'))
hikvisionRouter.use(express.raw({ type: () => true, limit: '8mb' }))

const col = (n: string) => mongoose.connection.collection(n)
const uuid = () => crypto.randomUUID()
const secret = () => process.env.JWT_ACCESS_SECRET || 'dev-only-secret'
export const hikToken = (serial: string) => crypto.createHmac('sha256', secret()).update('hik:' + serialOf(serial)).digest('hex').slice(0, 24)
export const hikPath = (serial: string) => `/hik/${encodeURIComponent(serialOf(serial))}/${hikToken(serial)}`
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

export type HikEvent = { pin: string; time: string; out: boolean }
const tag = (xml: string, t: string) => new RegExp(`<${t}>([^<]*)</${t}>`, 'i').exec(xml)?.[1]?.trim()

// One event body (JSON or XML text) → a person's clock event, or null for heartbeats, strangers and anything without an ID
export function eventFrom(text: string): HikEvent | null {
  let pin: string | undefined, time: string | undefined, status: string | undefined, type: string | undefined
  const t = text.trim()
  if (t.startsWith('{')) {
    let j: any
    try { j = JSON.parse(t) } catch { return null }
    const a = j?.AccessControllerEvent
    type = j?.eventType; time = j?.dateTime; pin = a?.employeeNoString ?? (a?.employeeNo != null ? String(a.employeeNo) : undefined); status = a?.attendanceStatus
  } else if (t.startsWith('<')) {
    type = tag(t, 'eventType'); time = tag(t, 'dateTime'); pin = tag(t, 'employeeNoString') ?? tag(t, 'employeeNo'); status = tag(t, 'attendanceStatus')
  } else return null
  if (type && type !== 'AccessControllerEvent') return null
  pin = String(pin ?? '').trim()
  if (!/^[A-Za-z0-9]{1,24}$/.test(pin) || !time) return null
  return { pin, time, out: status === 'checkOut' }
}

// A body is plain JSON/XML, or multipart (event text in one part, the photo in another): collect every text part
export function eventsFromBody(body: Buffer, contentType: string): HikEvent[] {
  const m = /boundary="?([^";]+)"?/i.exec(contentType)
  const texts: string[] = []
  if (m) {
    const raw = body.toString('latin1')
    for (const part of raw.split('--' + m[1])) {
      const cut = part.indexOf('\r\n\r\n')
      if (cut < 0) continue
      const head = part.slice(0, cut)
      if (/image\/|octet-stream/i.test(head)) continue
      texts.push(Buffer.from(part.slice(cut + 4), 'latin1').toString('utf8'))
    }
  } else texts.push(body.toString('utf8'))
  return texts.map(eventFrom).filter((e): e is HikEvent => !!e)
}

// "2026-12-16T10:15:00+02:00" has its own offset; without one the time is the terminal's wall clock
async function instant(d: any, s: string): Promise<Date | null> {
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) { const x = new Date(s); return isNaN(x.getTime()) ? null : x }
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(s)
  return m ? instantOf(d, m[1], m[2]) : null
}

hikvisionRouter.post('/:serial/:token', asyncHandler(async (req, res) => {
  const serial = serialOf(req.params.serial)
  const d = same(String(req.params.token), hikToken(serial)) ? await deviceBySerial(serial) : null
  if (!d) return res.status(403).type('text/plain').send('unknown terminal')
  await deviceIndexes()
  const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const events = eventsFromBody(body, String(req.headers['content-type'] ?? ''))
  let last: Date | null = null
  for (const e of events.slice(0, 200)) {
    const at = await instant(d, e.time)
    if (!at) continue
    const state = e.out ? 1 : 0
    // the same event sent twice (the terminal retries until it hears 200) is stored once and applied once
    const r = await col('device_punches').updateOne({ deviceId: d._id, pin: e.pin, at } as any, { $setOnInsert: { _id: uuid(), tenantId: d.tenantId, deviceId: d._id, pin: e.pin, at, state, verify: 0, status: 'received', receivedAt: new Date() } }, { upsert: true })
    if (r.upsertedId) await applyPunch(d, await col('device_punches').findOne({ _id: r.upsertedId } as any))
    if (!last || at > last) last = at
  }
  // keep a short sample of the newest body so the first real terminal can be checked against the layout (text parts only, never the photo)
  await touch(d, req, { brand: 'hikvision', ...(last && { lastPunchAt: last }), ...(events.length === 0 && body.length < 4000 && !/image\//i.test(String(req.headers['content-type'])) && { lastOtherBody: body.toString('utf8').slice(0, 1500) }) })
  res.status(200).type('text/plain').send('OK')
}))

if (require.main === module) {
  const j = (o: object) => JSON.stringify(o)
  const ev = { eventType: 'AccessControllerEvent', dateTime: '2026-12-16T10:15:00+02:00', AccessControllerEvent: { majorEventType: 5, subEventType: 75, employeeNoString: '7', attendanceStatus: 'checkOut' } }
  console.assert(eventFrom(j(ev))?.pin === '7' && eventFrom(j(ev))?.out === true, 'json event')
  console.assert(eventFrom(j({ eventType: 'AccessControllerEvent', dateTime: 'x', AccessControllerEvent: { majorEventType: 5, subEventType: 76 } })) === null, 'stranger has no ID')
  console.assert(eventFrom(j({ eventType: 'videoloss', dateTime: 'x' })) === null, 'heartbeat')
  console.assert(eventFrom('<EventNotificationAlert><eventType>AccessControllerEvent</eventType><dateTime>2026-12-16T10:00:00+02:00</dateTime><AccessControllerEvent><employeeNoString>12</employeeNoString></AccessControllerEvent></EventNotificationAlert>')?.pin === '12', 'xml')
  const mp = Buffer.concat([Buffer.from('--B\r\nContent-Disposition: form-data; name="event_log"\r\nContent-Type: application/json\r\n\r\n' + j(ev) + '\r\n--B\r\nContent-Disposition: form-data; name="Picture"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'), Buffer.from([0xff, 0xd8, 0x00]), Buffer.from('\r\n--B--\r\n')])
  console.assert(eventsFromBody(mp, 'multipart/form-data; boundary=B').length === 1, 'multipart with photo')
  console.assert(hikToken('ab12') === hikToken('AB12') && hikToken('ab12') !== hikToken('ab13'), 'token')
  console.log('hikvision self-check done')
}
