import { Router, RequestHandler } from 'express'
import multer from 'multer'
import { z } from 'zod'
import crypto from 'crypto'
import mongoose from 'mongoose'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { decryptField, last4 } from '../../shared/utils/crypto'
import { storage, storageConfigured } from '../../infrastructure/storage/storage'

// Proof that bank details were checked (MongoDB API only): a photo or PDF of the bank letter, statement or cheque the second person compared
// them with. Only Payroll admins add it; Payroll admins and Compliance officers open it. It belongs to the account number on file at the time:
// when the details are changed the old proof stops showing. The file is kept in storage; the employee record holds only the list.
export const bankProofRouter = Router()

const col = (n: string) => mongoose.connection.collection(n)
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }
const memory = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
const accept = (mw: RequestHandler): RequestHandler => (req, res, next) => mw(req, res, (err: any) => { if (!err) return next(); next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 'A file can be up to 5 MB' : 'The file could not be read', 400)) })
const idp = z.object({ id: z.string().uuid() })
const has = (req: any, ...roles: string[]) => req.user.roleIds.some((r: string) => roles.includes(r))

async function load(req: any, id: string) {
  const emp: any = await col('employees').findOne({ _id: id, tenantId: req.user.tenantId } as any)
  if (!emp) throw new AppError('Employee not found', 404)
  return emp
}
const current = (emp: any) => { try { return emp.bankAccountNo ? last4(decryptField(emp.bankAccountNo)) : null } catch { return null } }

bankProofRouter.post('/:id/bank/proof', validate(z.object({ params: idp })), accept(memory.single('file')), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  if (!has(req, 'payroll_admin')) throw new AppError('Only a Payroll admin can add proof that bank details were checked', 403)
  const emp = await load(req, String(req.params.id))
  const l4 = current(emp)
  if (!l4) throw new AppError('This person has no bank details to check', 400)
  const file = (req as any).file as { buffer: Buffer; mimetype: string; originalname: string } | undefined
  if (!storageConfigured()) throw new AppError('File storage is not set up yet. Ask your administrator.', 503)
  if (!file) throw new AppError('Choose a file first', 400)
  const ext = TYPES[file.mimetype]
  if (!ext) throw new AppError('Use a JPEG, PNG, WebP or PDF file', 400)
  const mine = (emp.bankProofs ?? []).filter((p: any) => p.bankLast4 === l4)
  if (mine.length >= 3) throw new AppError('Up to 3 proof files can be kept for one account', 409)
  const att = { id: crypto.randomUUID(), name: String(file.originalname).replace(/[^\w.\- ]/g, '_').slice(0, 80), type: file.mimetype, size: file.buffer.length, key: `bank-proof/${tenantId}/${emp._id}/${crypto.randomUUID()}.${ext}`, bankLast4: l4, userId, at: new Date() }
  await storage().put(att.key, file.buffer, file.mimetype)
  await col('employees').updateOne({ _id: emp._id, tenantId } as any, { $push: { bankProofs: att } } as any)
  await col('audit_logs').insertOne({ _id: crypto.randomUUID(), tenantId, userId, action: 'BANK_PROOF_ADDED', entityType: 'employee', entityId: emp._id, newValue: { name: att.name, size: att.size }, createdAt: new Date() } as any)
  res.status(201).json({ success: true, data: { id: att.id, name: att.name, type: att.type, at: att.at } })
}))

bankProofRouter.get('/:id/bank/proof/:pid', validate(z.object({ params: z.object({ id: z.string().uuid(), pid: z.string().uuid() }) })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  if (!has(req, 'payroll_admin', 'compliance_officer')) throw new AppError('Only Payroll and Compliance can open this', 403)
  const emp = await load(req, String(req.params.id))
  const a = (emp.bankProofs ?? []).find((p: any) => p.id === String(req.params.pid) && p.bankLast4 === current(emp))
  if (!a) throw new AppError('File not found', 404)
  await col('audit_logs').insertOne({ _id: crypto.randomUUID(), tenantId, userId, action: 'BANK_PROOF_VIEWED', entityType: 'employee', entityId: emp._id, newValue: { name: a.name }, createdAt: new Date() } as any)
  res.json({ success: true, data: { url: await storage().signedUrl(a.key, 300, a.name), name: a.name, type: a.type } })
}))
