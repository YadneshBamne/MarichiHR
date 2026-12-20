import { Router, RequestHandler } from 'express'
import multer from 'multer'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { storage, storageConfigured } from '../../infrastructure/storage/storage'

// Receipts on an expense claim (MongoDB API only): a photo or PDF, up to 5 MB each, 5 a claim. The claimant adds them while the claim is still
// in the approval steps; the claimant, their manager and Finance/HR can open them. Files are kept in storage; the claim only holds the list.
export const expenseReceiptsRouter = Router()

const col = (n: string) => mongoose.connection.collection(n)
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }
const memory = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
const accept = (mw: RequestHandler): RequestHandler => (req, res, next) => mw(req, res, (err: any) => { if (!err) return next(); next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 'A receipt can be up to 5 MB' : 'The file could not be read', 400)) })
const idp = z.object({ id: z.string().uuid() })
const STAFF = ['hr_admin', 'payroll_admin', 'system_admin', 'compliance_officer']
const view = (a: any) => ({ id: a.id, name: a.name, type: a.type, size: a.size, at: a.at })

// The claim, if this person may see it: their own, their report's (manager), or any claim for Finance/HR. Anyone else gets a 404.
async function load(req: any, id: string) {
  const { tenantId, employeeId, roleIds } = req.user!
  const claim: any = await col('reimbursement_claims').findOne({ _id: id, tenantId } as any)
  if (!claim) throw new AppError('Claim not found', 404)
  const mine = !!employeeId && claim.employeeId === employeeId
  const staff = roleIds.some((r: string) => STAFF.includes(r))
  let manager = false
  if (!mine && !staff && employeeId) manager = !!(await col('employees').findOne({ _id: claim.employeeId, tenantId, managerId: employeeId } as any, { projection: { _id: 1 } }))
  if (!mine && !staff && !manager) throw new AppError('Claim not found', 404)
  return { claim, mine }
}

expenseReceiptsRouter.get('/claims/:id/receipts', validate(z.object({ params: idp })), asyncHandler(async (req, res) => {
  const { claim } = await load(req, String(req.params.id))
  res.json({ success: true, data: (claim.receipts ?? []).map(view) })
}))

expenseReceiptsRouter.post('/claims/:id/receipts', validate(z.object({ params: idp })), accept(memory.single('file')), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const { claim, mine } = await load(req, String(req.params.id))
  if (!mine) throw new AppError('Only the person who made the claim can add receipts', 403)
  if (!['submitted', 'manager_approved'].includes(claim.status)) throw new AppError('This claim has already been decided, so a receipt can no longer be added', 409)
  const file = (req as any).file as { buffer: Buffer; mimetype: string; originalname: string } | undefined
  if (!storageConfigured()) throw new AppError('File storage is not set up yet. Ask your administrator.', 503)
  if (!file) throw new AppError('Choose a file first', 400)
  const ext = TYPES[file.mimetype]
  if (!ext) throw new AppError('Use a JPEG, PNG, WebP or PDF file', 400)
  if ((claim.receipts ?? []).length >= 5) throw new AppError('A claim can hold 5 receipts', 409)
  const att = { id: crypto.randomUUID(), name: String(file.originalname).replace(/[^\w.\- ]/g, '_').slice(0, 80), type: file.mimetype, size: file.buffer.length, key: `expenses/${tenantId}/${claim._id}/${crypto.randomUUID()}.${ext}`, userId, at: new Date() }
  await storage().put(att.key, file.buffer, file.mimetype)
  await col('reimbursement_claims').updateOne({ _id: claim._id, tenantId } as any, { $push: { receipts: att } } as any)
  await col('audit_logs').insertOne({ _id: crypto.randomUUID(), tenantId, userId, action: 'EXPENSE_RECEIPT_ADDED', entityType: 'reimbursement_claim', entityId: claim._id, newValue: { name: att.name, size: att.size }, createdAt: new Date() } as any)
  res.status(201).json({ success: true, data: view(att) })
}))

expenseReceiptsRouter.get('/claims/:id/receipts/:rid', validate(z.object({ params: z.object({ id: z.string().uuid(), rid: z.string().uuid() }) })), asyncHandler(async (req, res) => {
  const { claim } = await load(req, String(req.params.id))
  const a = (claim.receipts ?? []).find((x: any) => x.id === String(req.params.rid))
  if (!a) throw new AppError('Receipt not found', 404)
  res.json({ success: true, data: { url: await storage().signedUrl(a.key, 300, a.name), name: a.name, type: a.type } })
}))
