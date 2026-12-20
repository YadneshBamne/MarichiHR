import { Router, RequestHandler } from 'express'
import multer from 'multer'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { authenticate } from '../../middleware/auth.middleware'
import { requireRoles } from '../../middleware/rbac.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { storage, storageConfigured } from '../../infrastructure/storage/storage'
import { notify } from '../../infrastructure/notifications/notify'
import { prisma } from '../../infrastructure/database/prisma'
import { handlersFor, hashKey, mayHandle, metaCol, metaOf } from './grievances.service'

// Files on a grievance (photos and PDFs, up to 5 MB each, 5 a case) and how long closed cases are kept. MongoDB API only.
// The raiser adds files (a named raiser by case, an anonymous one with the case key); the HR admins who may handle the case open them.
// A file name or photo can identify its sender, so an anonymous raiser is told to prefer a PDF.
export const grievanceExtrasRouter = Router()
grievanceExtrasRouter.use(authenticate)
const idp = z.object({ id: z.string().uuid() })
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }
const MAX_FILES = 5
const memory = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
const accept = (mw: RequestHandler): RequestHandler => (req, res, next) => mw(req, res, (err: any) => { if (!err) return next(); next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 'A file can be up to 5 MB' : 'The file could not be read', 400)) })
const grievances = () => mongoose.connection.collection('grievances')

async function store(tenantId: string, g: any, file: { buffer: Buffer; mimetype: string; originalname: string } | undefined) {
  if (!storageConfigured()) throw new AppError('File storage is not set up yet. Ask your administrator.', 503)
  if (!file) throw new AppError('Choose a file first', 400)
  const ext = TYPES[file.mimetype]
  if (!ext) throw new AppError('Use a JPEG, PNG, WebP or PDF file', 400)
  if (g.status === 'closed') throw new AppError('This case is closed', 400)
  const meta = await metaOf(g.id)
  if ((meta?.attachments ?? []).length >= MAX_FILES) throw new AppError(`A case can hold ${MAX_FILES} files`, 409)
  const att = { id: crypto.randomUUID(), name: String(file.originalname).replace(/[^\w.\- ]/g, '_').slice(0, 80), type: file.mimetype, size: file.buffer.length, key: `grievances/${tenantId}/${g.id}/${crypto.randomUUID()}.${ext}`, at: new Date() }
  await storage().put(att.key, file.buffer, file.mimetype)
  await metaCol().updateOne({ _id: g.id as any }, { $set: { tenantId }, $push: { attachments: att } } as any, { upsert: true })
  const handlers = g.assignedToUserId ? [g.assignedToUserId] : await handlersFor(tenantId, g)
  await notify({ tenantId, userIds: handlers, type: 'grievance.reply', title: `A file was added to ${g.ticketNo}`, body: g.subject, link: `/grievances/${g.id}`, entityType: 'grievance', entityId: g.id })
  return { id: att.id, name: att.name, type: att.type, size: att.size }
}

const find = async (where: Record<string, unknown>) => {
  const g: any = await prisma.grievance.findFirst({ where })
  return g
}
const urlOf = async (g: any, aid: string) => {
  const a = ((await metaOf(g.id))?.attachments ?? []).find((x: any) => x.id === aid)
  if (!a) throw new AppError('File not found', 404)
  return { url: await storage().signedUrl(a.key, 300, a.name), name: a.name, type: a.type }
}

// (the anonymous routes come first: "anonymous" would otherwise be read as a case id)
// An anonymous raiser adds one with the case key (sent in the form, never in the address)
grievanceExtrasRouter.post('/anonymous/attachments', accept(memory.single('file')), asyncHandler(async (req, res) => {
  const { tenantId } = req.user!
  const key = String(req.body?.caseKey ?? '').trim()
  if (key.length < 10) throw new AppError('Enter your case key', 400)
  const g = await find({ tenantId, anonymous: true, caseKeyHash: hashKey(key) })
  if (!g) throw new AppError('No case matches that key', 404)
  res.status(201).json({ success: true, data: await store(tenantId, g, (req as any).file) })
}))
grievanceExtrasRouter.post('/anonymous/attachments/url', validate(z.object({ body: z.object({ caseKey: z.string().trim().min(10).max(40), attachmentId: z.string().uuid() }).strict() })), asyncHandler(async (req, res) => {
  const g = await find({ tenantId: req.user!.tenantId, anonymous: true, caseKeyHash: hashKey(req.body.caseKey) })
  if (!g) throw new AppError('No case matches that key', 404)
  res.json({ success: true, data: await urlOf(g, req.body.attachmentId) })
}))
// A named raiser adds a file to their case
grievanceExtrasRouter.post('/:id/attachments', validate(z.object({ params: idp })), accept(memory.single('file')), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const g = await find({ id: String(req.params.id), tenantId, raisedByUserId: userId })
  if (!g) throw new AppError('Case not found', 404)
  res.status(201).json({ success: true, data: await store(tenantId, g, (req as any).file) })
}))
// The raiser or an HR admin who may handle the case opens a file
grievanceExtrasRouter.get('/:id/attachments/:aid', validate(z.object({ params: z.object({ id: z.string().uuid(), aid: z.string().uuid() }) })), asyncHandler(async (req, res) => {
  const { tenantId, userId, roleIds } = req.user!
  const g = await find({ id: String(req.params.id), tenantId })
  if (!g) throw new AppError('Case not found', 404)
  const mine = g.raisedByUserId === userId
  if (!mine && !(roleIds.includes('hr_admin') && (await mayHandle(req.user!, g, await metaOf(g.id))))) throw new AppError('Case not found', 404)
  res.json({ success: true, data: await urlOf(g, String(req.params.aid)) })
}))

// How long closed cases are kept
const KEEP_DEFAULT = 7
const tenants = () => mongoose.connection.collection('tenants')
export const retentionYears = async (tenantId: string) => { const t: any = await tenants().findOne({ _id: tenantId as any }, { projection: { grievanceRetentionYears: 1 } }); return Number(t?.grievanceRetentionYears) || KEEP_DEFAULT }
grievanceExtrasRouter.get('/settings', requireRoles('hr_admin', 'system_admin'), asyncHandler(async (req, res) => { res.json({ success: true, data: { retentionYears: await retentionYears(req.user!.tenantId), default: KEEP_DEFAULT } }) }))
grievanceExtrasRouter.put('/settings', requireRoles('system_admin'), validate(z.object({ body: z.object({ retentionYears: z.number().int().min(1).max(15) }).strict() })), asyncHandler(async (req, res) => {
  await tenants().updateOne({ _id: req.user!.tenantId as any }, { $set: { grievanceRetentionYears: req.body.retentionYears } })
  await mongoose.connection.collection('audit_logs').insertOne({ _id: crypto.randomUUID() as any, tenantId: req.user!.tenantId, userId: req.user!.userId, action: 'GRIEVANCE_RETENTION_SET', entityType: 'tenant', entityId: req.user!.tenantId, newValue: { retentionYears: req.body.retentionYears }, createdAt: new Date() })
  res.json({ success: true, data: { retentionYears: req.body.retentionYears } })
}))

// Daily job: cases closed longer ago than the company's retention period are deleted for good, with their messages and files.
export async function grievanceRetentionRun(tenantId: string) {
  const years = await retentionYears(tenantId)
  const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years)
  const old: any[] = await grievances().find({ tenantId, status: { $in: ['resolved', 'closed'] }, resolvedAt: { $lt: cutoff } } as any).limit(200).toArray()
  for (const g of old) {
    const meta: any = await metaCol().findOne({ _id: g._id })
    if (storageConfigured()) for (const a of meta?.attachments ?? []) await storage().remove(a.key).catch(() => null)
    await mongoose.connection.collection('grievance_messages').deleteMany({ grievanceId: g._id } as any)
    await metaCol().deleteOne({ _id: g._id })
    await grievances().deleteOne({ _id: g._id })
  }
  if (old.length) await mongoose.connection.collection('audit_logs').insertOne({ _id: crypto.randomUUID() as any, tenantId, userId: null, action: 'GRIEVANCES_PURGED', entityType: 'grievance', entityId: tenantId, newValue: { cases: old.length, olderThanYears: years }, createdAt: new Date() })
  return old.length
}
