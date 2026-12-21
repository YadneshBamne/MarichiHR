import { redis } from '../../infrastructure/cache/redis'
import { Router } from 'express'
import { z } from 'zod'
import { authenticate } from '../../middleware/auth.middleware'
import { requirePermission } from '../../middleware/rbac.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { prisma } from '../../infrastructure/database/prisma'
import { JOBS, getCronQueue } from '../../infrastructure/jobs/jobs'
import { CATEGORIES, Prefs } from '../../infrastructure/notifications/preferences'
import { pushPublicKey, subscribe, unsubscribe } from '../../infrastructure/notifications/push'
import { smtpClient, mandrillPing } from '../../infrastructure/notifications/notify'
import { getSettings, platformChannels } from '../../infrastructure/notifications/notify.settings'

// ─── IN-APP NOTIFICATIONS (/notifications) ─────────────────────
export const notificationsRouter = Router()
notificationsRouter.use(authenticate)

notificationsRouter.get('/', asyncHandler(async (req, res) => {
  const { userId, tenantId } = req.user!
  const where = { userId, tenantId, ...(req.query.unread === 'true' && { readAt: null }) }
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({
      where, orderBy: { createdAt: 'desc' }, take: Math.min(Number(req.query.limit) || 30, 100),
      select: { id: true, type: true, title: true, body: true, link: true, entityType: true, entityId: true, readAt: true, createdAt: true },
    }),
    prisma.notification.count({ where: { userId, tenantId, readAt: null } }),
  ])
  res.json({ success: true, data: { items, unread } })
}))

// Each person's delivery choices per category (the bell always gets everything)
notificationsRouter.get('/preferences', asyncHandler(async (req, res) => {
  const u = await prisma.user.findFirst({ where: { id: req.user!.userId, tenantId: req.user!.tenantId }, select: { notifyPrefs: true } })
  const prefs = (u?.notifyPrefs ?? {}) as Prefs
  // a channel shows here only when the server offers it AND the company has switched it on
  const plat = platformChannels(), cfg = await getSettings(req.user!.tenantId)
  res.json({ success: true, data: {
    channels: { email: plat.email && (cfg?.s.email.enabled ?? true), whatsapp: plat.whatsapp && (cfg?.s.whatsapp.enabled ?? true), push: !!pushPublicKey() && (cfg?.s.push.enabled ?? true), sms: plat.sms && !!cfg?.s.sms.enabled },
    whatsappConsent: !!(prefs as any).whatsappConsent,
    devices: await prisma.pushSubscription.count({ where: { userId: req.user!.userId } }),
    categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, hint: c.hint, mandatory: c.mandatory, email: c.mandatory || prefs[c.key]?.email !== false, whatsapp: prefs[c.key]?.whatsapp !== false, push: c.mandatory || prefs[c.key]?.push !== false, sms: prefs[c.key]?.sms === true })),
  } })
}))

const Channel = z.object({ email: z.boolean().optional(), whatsapp: z.boolean().optional(), push: z.boolean().optional(), sms: z.boolean().optional() }).strict()
const PrefsBody = z.object({ prefs: z.object(Object.fromEntries(CATEGORIES.map((c) => [c.key, Channel.optional()]))).strict().optional(), whatsappConsent: z.boolean().optional() }).strict()
notificationsRouter.put('/preferences', validate(z.object({ body: PrefsBody })), asyncHandler(async (req, res) => {
  const { userId, tenantId } = req.user!
  const u = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { notifyPrefs: true } })
  if (!u) throw new AppError('User not found', 404)
  const merged: Record<string, unknown> = { ...((u.notifyPrefs ?? {}) as object) }
  for (const [k, v] of Object.entries((req.body.prefs ?? {}) as Record<string, { email?: boolean; whatsapp?: boolean; push?: boolean; sms?: boolean } | undefined>)) {
    if (!v) continue
    // pay and policy email and phone alerts cannot be switched off; WhatsApp is always the person's own choice
    const mandatory = CATEGORIES.find((c) => c.key === k)?.mandatory
    merged[k] = { ...((merged[k] as object) ?? {}), ...(mandatory ? (v.whatsapp === undefined ? {} : { whatsapp: v.whatsapp }) : v) }
  }
  // Agreeing to WhatsApp is the person's own tick; nobody is messaged before it
  if (req.body.whatsappConsent === true) merged.whatsappConsent = { at: new Date().toISOString() }
  if (req.body.whatsappConsent === false) delete merged.whatsappConsent
  await prisma.user.update({ where: { id: userId }, data: { notifyPrefs: merged as any } })
  res.json({ success: true, data: merged })
}))

// Push on this device: the public key to subscribe with, then save or remove the subscription
notificationsRouter.get('/push/key', asyncHandler(async (_req, res) => { res.json({ success: true, data: { key: pushPublicKey() } }) }))
const Sub = z.object({ endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'https only'), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }).strict(), expirationTime: z.any().optional() }).strict()
notificationsRouter.post('/push/subscribe', validate(z.object({ body: Sub })), asyncHandler(async (req, res) => {
  if (!pushPublicKey()) throw new AppError('Push notifications are not set up on this server', 503)
  await subscribe(req.user!.tenantId, req.user!.userId, req.body, req.headers['user-agent'])
  res.status(201).json({ success: true, data: { subscribed: true } })
}))
notificationsRouter.post('/push/unsubscribe', validate(z.object({ body: z.object({ endpoint: z.string().url().max(1000) }).strict() })), asyncHandler(async (req, res) => {
  await unsubscribe(req.user!.userId, req.body.endpoint)
  res.json({ success: true, data: { subscribed: false } })
}))

notificationsRouter.post('/read-all', asyncHandler(async (req, res) => {
  const { userId, tenantId } = req.user!
  const r = await prisma.notification.updateMany({ where: { userId, tenantId, readAt: null }, data: { readAt: new Date() } })
  res.json({ success: true, data: { updated: r.count } })
}))

notificationsRouter.post('/:id/read', validate(z.object({ params: z.object({ id: z.string().uuid() }) })), asyncHandler(async (req, res) => {
  const { userId, tenantId } = req.user!
  const n = await prisma.notification.findFirst({ where: { id: String(req.params.id), userId, tenantId } })
  if (!n) throw new AppError('Notification not found', 404)
  const updated = n.readAt ? n : await prisma.notification.update({ where: { id: n.id }, data: { readAt: new Date() } })
  res.json({ success: true, data: updated })
}))

// ─── SCHEDULED JOBS (/system/jobs) ─────────────────────────────
export const systemRouter = Router()
systemRouter.use(authenticate, requirePermission('system:configure'))

systemRouter.get('/jobs', asyncHandler(async (_req, res) => {
  if (process.env.DB_PROVIDER === 'mongo') {
    // MongoDB API: the timetable is in the database; show when each job last ran and when it runs next
    const { default: mongoose } = await import('mongoose')
    const { nextSlot } = await import('../../infrastructure/jobs/mongo-scheduler')
    const { activeJobNames } = await import('../../infrastructure/jobs/jobs')
    const on = new Set(activeJobNames())
    const rows: any[] = await mongoose.connection.collection('job_runs').find({}).toArray()
    return res.json({ success: true, data: Object.entries(JOBS).map(([name, def]) => { const r = rows.find((x) => String(x._id) === name); return { name, description: def.description, pattern: def.pattern, scheduled: on.has(name), nextRunAt: on.has(name) ? nextSlot(def.pattern).toISOString() : null, lastRunAt: r?.lastRunAt ?? null, lastError: r?.lastError ?? null } }) })
  }
  const schedulers = await getCronQueue().getJobSchedulers()
  res.json({
    success: true,
    data: Object.entries(JOBS).map(([name, def]) => {
      const s = schedulers.find((x) => x.key === name)
      return { name, description: def.description, pattern: def.pattern, scheduled: !!s, nextRunAt: s?.next ? new Date(s.next).toISOString() : null }
    }),
  })
}))

// Email set-up check for system admins: which settings exist (never their values) and whether the SMTP login works. Sends no email.
systemRouter.get('/email-check', asyncHandler(async (_req, res) => {
  const set = (k: string) => !!process.env[k]
  const out: Record<string, unknown> = {
    transport: process.env.EMAIL_TRANSPORT || 'log (not set)', channels: process.env.NOTIFY_CHANNELS || 'email (default)', appUrl: process.env.APP_URL || process.env.CLIENT_URL || null,
    smtp: { host: process.env.SMTP_HOST || null, port: process.env.SMTP_PORT || null, secure: process.env.SMTP_SECURE || null, user: set('SMTP_USER'), pass: set('SMTP_PASS'), from: process.env.SMTP_FROM || null },
  }
  if (process.env.EMAIL_TRANSPORT === 'mandrill') {
    try { await mandrillPing(); out.mandrillLogin = 'ok' } catch (e: any) { out.mandrillLogin = `failed: ${String(e?.message).slice(0, 160)}` }
  }
  if (process.env.EMAIL_TRANSPORT === 'smtp') {
    try { await Promise.race([smtpClient().verify(), new Promise((_, no) => setTimeout(() => no(new Error('timed out after 12 s: the host cannot reach the SMTP server')), 12000))]); out.smtpLogin = 'ok' } catch (e: any) { out.smtpLogin = `failed: ${String(e?.message).slice(0, 160)}` }
  }
  res.json({ success: true, data: out })
}))

// Runs a job now, in this request, and returns its result (jobs are idempotent)
systemRouter.post('/jobs/:name/run', asyncHandler(async (req, res) => {
  const def = JOBS[String(req.params.name)]
  if (!def) throw new AppError('Unknown job', 404)
  // heavy jobs: at most 6 runs a minute per company and job
  const k = `jobrun:${req.user!.tenantId}:${req.params.name}`
  const n = await redis.multi().incr(k).expire(k, 60).exec().then((r) => Number(r?.[0]?.[1] ?? 0)).catch(() => 0)
  if (n > 6) throw new AppError('This job was run too often just now. Wait a minute and try again.', 429)
  res.json({ success: true, data: await def.run(req.user!.tenantId) })
}))
