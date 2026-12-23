import { Router } from 'express'
import { z } from 'zod'
import mongoose from 'mongoose'
import { authenticate } from '../../middleware/auth.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { Employee, AuditLog } from '../../infrastructure/mongo/mongo'
import { emailTransport, smsTransport, whatsappTransport } from '../../infrastructure/notifications/notify'
import { WA_KINDS, getSettings, normalize, platformChannels, repairNumber, saveSettings, usageOf, validNumber } from '../../infrastructure/notifications/notify.settings'

// The company's own choices for email, WhatsApp and phone alerts (Settings > Notifications). HR and System admins only. MongoDB API only.
export const notificationSettingsRouter = Router()
notificationSettingsRouter.use(authenticate)
notificationSettingsRouter.use((req, _res, next) => { if (!req.user!.roleIds.some((r: string) => ['hr_admin', 'system_admin'].includes(r))) return next(new AppError('Only HR and System admins can change notification settings', 403)); next() })

const col = (n: string) => mongoose.connection.collection(n)
const ok = (res: any, data: unknown) => res.json({ success: true, data })
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 21:00')
const Body = z.object({
  email: z.object({ enabled: z.boolean(), kinds: z.object(Object.fromEntries(WA_KINDS.map((k) => [k.key, z.boolean()]))).strict().optional() }).strict(),
  whatsapp: z.object({ enabled: z.boolean(), kinds: z.object(Object.fromEntries(WA_KINDS.map((k) => [k.key, z.boolean()]))).strict(), monthlyLimit: z.number().int().min(0).max(1_000_000) }).strict(),
  push: z.object({ enabled: z.boolean() }).strict(),
  sms: z.object({ enabled: z.boolean() }).strict(),
  quiet: z.object({ enabled: z.boolean(), from: HHMM, to: HHMM }).strict(),
}).strict()

notificationSettingsRouter.get('/', asyncHandler(async (req, res) => {
  const { tenantId } = req.user!
  const cfg = await getSettings(tenantId)
  const smsConnected = !!(await require('../../integrations/connections/store.mongo').activeSms(tenantId))
  ok(res, { settings: cfg!.s, platform: { ...platformChannels(), smsConnected }, kinds: WA_KINDS, usedThisMonth: await usageOf(tenantId), timezone: cfg!.tz })
}))
notificationSettingsRouter.put('/', validate(z.object({ body: Body })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const before = (await getSettings(tenantId))!.s
  const s = normalize(req.body)
  await saveSettings(tenantId, s)
  await AuditLog.create({ tenantId, userId, action: 'NOTIFY_SETTINGS_CHANGED', entityType: 'tenant', entityId: tenantId, oldValue: { email: before.email.enabled, emailKinds: Object.values(before.email.kinds).filter(Boolean).length, whatsapp: before.whatsapp.enabled, push: before.push.enabled }, newValue: { email: s.email.enabled, emailKinds: Object.values(s.email.kinds).filter(Boolean).length, whatsapp: s.whatsapp.enabled, push: s.push.enabled, limit: s.whatsapp.monthlyLimit } })
  ok(res, s)
}))

// A test message to the admin's own email address or mobile: shows at once whether the channel works
const plainError = (e: any) => String(e?.message ?? e).replace(/apiKey=\S+/gi, '').slice(0, 200)
notificationSettingsRouter.post('/test', validate(z.object({ body: z.object({ channel: z.enum(['email', 'whatsapp', 'sms']) }).strict() })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const p = platformChannels()
  const u: any = await col('users').findOne({ _id: userId } as any)
  const e: any = await col('employees').findOne({ userId, tenantId } as any)
  const to = { name: u?.fullName ?? 'there', email: u?.email, phone: e?.mobileWork || e?.mobilePersonal }
  const msg = { to, subject: 'Test message from MarichiHR', text: 'If you can read this, this channel is working.', type: 'general.test', link: '/settings/notifications' }
  if (req.body.channel === 'email') {
    if (!p.email) return ok(res, { ok: false, message: 'Email is not set up on this server yet. Ask whoever looks after the system.' })
    try { await emailTransport().send(msg) } catch (err) { return ok(res, { ok: false, message: `The email could not be sent: ${plainError(err)}` }) }
    return ok(res, { ok: true, message: p.emailLive ? `A test email was sent to ${to.email}.` : 'The server is in test mode, so no real email leaves it. Ask whoever looks after the system to switch email on.' })
  }
  if (req.body.channel === 'sms') {
    if (!p.sms) return ok(res, { ok: false, message: 'Text messages are not set up on this server yet. Ask whoever looks after the system.' })
    if (!validNumber(to.phone)) return ok(res, { ok: false, message: 'Your own mobile number is missing or not in the form +260971234567. Add it on your profile first.' })
    try { await smsTransport.send({ ...msg, tenantId }) } catch (err) { return ok(res, { ok: false, message: `The text message could not be sent: ${plainError(err)}` }) }
    return ok(res, { ok: true, message: 'A test text message was sent to your mobile.' })
  }
  if (!p.whatsapp) return ok(res, { ok: false, message: 'WhatsApp is not set up on this server yet. Ask whoever looks after the system.' })
  if (!validNumber(to.phone)) return ok(res, { ok: false, message: 'Your own mobile number is missing or not in the form +260971234567. Add it on your profile first.' })
  try { await whatsappTransport.send(msg) } catch (err) { return ok(res, { ok: false, message: `The WhatsApp message could not be sent: ${plainError(err)}` }) }
  ok(res, { ok: true, message: 'A test WhatsApp message was sent to your mobile. It can take a minute to arrive.' })
}))

// What was sent in the last 30 days: who, which channel, sent or not, and why in plain words
notificationSettingsRouter.get('/log', validate(z.object({ query: z.object({ channel: z.enum(['email', 'whatsapp', 'push', 'sms']).optional(), status: z.enum(['sent', 'failed', 'skipped', 'held']).optional() }) })), asyncHandler(async (req, res) => {
  const { tenantId } = req.user!
  const since = new Date(Date.now() - 30 * 86400000)
  const rows: any[] = await col('notifications').find({ tenantId, createdAt: { $gte: since }, 'deliveries.0': { $exists: true } } as any).sort({ createdAt: -1 }).limit(600).toArray()
  const names = new Map(((await col('users').find({ _id: { $in: [...new Set(rows.map((r) => r.userId))] } } as any, { projection: { fullName: 1 } }).toArray()) as any[]).map((u) => [String(u._id), u.fullName]))
  const out: any[] = []
  for (const n of rows) for (const d of n.deliveries as any[]) {
    if (req.query.channel && d.channel !== req.query.channel) continue
    if (req.query.status && d.status !== req.query.status) continue
    out.push({ at: d.at ?? n.createdAt, person: names.get(n.userId) ?? '—', title: n.title, channel: d.channel, status: d.status, reason: d.reason ?? d.error ?? d.note ?? null })
  }
  const counts = out.reduce((a: any, r) => ((a[r.status] = (a[r.status] || 0) + 1), a), {})
  ok(res, { counts, items: out.slice(0, 200) })
}))

// People whose mobile number WhatsApp cannot use, and what the fixed number would be
async function numberCheck(tenantId: string) {
  const cfg = await getSettings(tenantId)
  const emps: any[] = await Employee.find({ tenantId, employmentStatus: { $ne: 'terminated' } }).select('firstName lastName employeeCode mobileWork mobilePersonal').lean()
  let good = 0, missing = 0
  const bad: any[] = []
  for (const e of emps) {
    const field = e.mobileWork ? 'mobileWork' : e.mobilePersonal ? 'mobilePersonal' : null
    if (!field) { missing++; continue }
    if (validNumber(e[field])) { good++; continue }
    bad.push({ id: e._id, name: `${e.firstName} ${e.lastName}`, code: e.employeeCode, field, number: e[field], fixed: repairNumber(e[field], cfg!.country) })
  }
  return { total: emps.length, good, missing, bad }
}
notificationSettingsRouter.get('/numbers', asyncHandler(async (req, res) => {
  const c = await numberCheck(req.user!.tenantId)
  ok(res, { total: c.total, good: c.good, missing: c.missing, bad: c.bad.length, fixable: c.bad.filter((b) => b.fixed).length, people: c.bad.slice(0, 300) })
}))
// HR approves the list shown; each number is re-checked here, and a number another person already has is left alone
notificationSettingsRouter.post('/numbers/fix', validate(z.object({ body: z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict() })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const c = await numberCheck(tenantId)
  let fixed = 0, skipped = 0
  for (const b of c.bad.filter((x) => req.body.ids.includes(x.id) && x.fixed)) {
    const clash = await Employee.findOne({ tenantId, _id: { $ne: b.id }, $or: [{ mobilePersonal: b.fixed }, { mobileWork: b.fixed }] }).select('_id').lean()
    if (clash) { skipped++; continue }
    await Employee.updateOne({ _id: b.id, tenantId }, { $set: { [b.field]: b.fixed } })
    fixed++
  }
  await AuditLog.create({ tenantId, userId, action: 'MOBILE_NUMBERS_FIXED', entityType: 'tenant', entityId: tenantId, newValue: { fixed, skipped } })
  ok(res, { fixed, skipped })
}))
