import { Router } from 'express'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { authenticate } from '../../middleware/auth.middleware'
import { requireFeature, tenantModules } from '../../middleware/module.middleware.mongo'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { redis, soft } from '../../infrastructure/cache/redis'
import { Tenant, Employee, AuditLog } from '../../infrastructure/mongo/mongo'
import { entitlements } from '../company/plans.catalog'
import { assistantConfigured, runAssistant } from './assistant.engine'

// The MarichiHR assistant (MongoDB mode). Needs the "assistant" feature on the company's plan and a model key on the server (ANTHROPIC_API_KEY, or ASSISTANT_PROVIDER=openai with ASSISTANT_API_KEY).
// The browser sends the conversation so far; nothing is stored. Only the tool names used are written to the audit log, never the text.
export const assistantRouter = Router()
assistantRouter.use(authenticate, requireFeature('assistant'))
const PER_HOUR = 40

assistantRouter.get('/status', asyncHandler(async (_req, res) => { res.json({ success: true, data: { configured: assistantConfigured() } }) }))

// Thumbs up or down on an answer. Only the first part of the question and answer is kept, and only a System admin can read them (to see what to improve).
const Feedback = z.object({ rating: z.enum(['up', 'down']), question: z.string().trim().max(500), answer: z.string().trim().max(1200), note: z.string().trim().max(300).optional() }).strict()
assistantRouter.post('/feedback', validate(z.object({ body: Feedback })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  await mongoose.connection.collection('assistant_feedback').insertOne({ _id: crypto.randomUUID() as any, tenantId, userId, ...req.body, createdAt: new Date() })
  res.status(201).json({ success: true, data: { saved: true } })
}))
assistantRouter.get('/feedback', asyncHandler(async (req, res) => {
  if (!req.user!.roleIds.includes('system_admin')) throw new AppError('Only a System admin can read the feedback', 403)
  const rows: any[] = await mongoose.connection.collection('assistant_feedback').find({ tenantId: req.user!.tenantId } as any).sort({ createdAt: -1 }).limit(200).toArray()
  const up = rows.filter((r) => r.rating === 'up').length
  res.json({ success: true, data: { helpful: up, notHelpful: rows.length - up, items: rows.map((r) => ({ at: r.createdAt, rating: r.rating, question: r.question, answer: r.answer, note: r.note ?? null })) } })
}))
const Chat = z.object({ messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(2000) }).strict()).min(1).max(20) }).strict()
assistantRouter.post('/chat', validate(z.object({ body: Chat })), asyncHandler(async (req, res) => {
  const { tenantId, userId, employeeId, roleIds } = req.user!
  const messages = req.body.messages as { role: 'user' | 'assistant'; content: string }[]
  if (messages[messages.length - 1].role !== 'user') throw new AppError('The last message must be from you', 400)
  if (!assistantConfigured()) throw new AppError('The assistant is not set up on this server yet.', 503, 'ASSISTANT_NOT_CONFIGURED')
  const used = await soft(async () => { const k = `assistant:${userId}:${Math.floor(Date.now() / 3_600_000)}`; const n = await redis.incr(k); if (n === 1) await redis.expire(k, 3700); return n }, 0)
  if (used > PER_HOUR) throw new AppError(`You've reached ${PER_HOUR} assistant messages this hour. Try again later.`, 429)
  const [t, e]: any[] = await Promise.all([Tenant.findById(tenantId).select('name slug plan addons modules').lean(), employeeId ? Employee.findOne({ _id: employeeId, tenantId }).select('firstName lastName').lean() : null])
  // while a free model service is used, only the companies named here may use the assistant (free tiers can keep what is sent to them)
  const only = (process.env.ASSISTANT_ONLY_COMPANIES ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  if (only.length && !only.includes(t?.slug)) throw new AppError('The assistant is not switched on for your company yet.', 403, 'ASSISTANT_NOT_ENABLED')
  const ent = entitlements(t?.plan, t?.addons)
  const features = [...new Set([...(await tenantModules(tenantId)), ...ent.features])]
  let r: Awaited<ReturnType<typeof runAssistant>>
  try { r = await runAssistant({ tenantId, userId, employeeId, roleIds, features }, { company: t?.name ?? 'your company', name: e ? `${e.firstName} ${e.lastName}` : 'the user' }, messages) } catch (e: any) {
    // the model service itself failed or said slow down: say so plainly (the reason is only in the server log)
    if (typeof e?.status === 'number') { console.error('[assistant] model service:', e.message); throw e.status === 429 ? new AppError('The assistant is busy right now. Please try again in a minute.', 429, 'ASSISTANT_BUSY') : new AppError('The assistant could not answer just now. Please try again.', 502, 'ASSISTANT_UNAVAILABLE') }
    throw e
  }
  await AuditLog.create({ tenantId, userId, action: 'ASSISTANT_USED', entityType: 'assistant', entityId: userId, newValue: { tools: r.toolsUsed } })
  res.json({ success: true, data: { reply: r.reply, proposals: r.proposals } })
}))
