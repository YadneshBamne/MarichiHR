import crypto from 'crypto'
import mongoose from 'mongoose'
import { encryptField, decryptField } from '../../shared/utils/crypto'
import type { ErpTokens } from '../erp/types'

// Each company's own connections to outside services (accounting systems, SMS providers). Settings and tokens are stored encrypted, per company.
// MongoDB API only. A secret never leaves this file in clear text except to the code that calls the other service.
const col = () => mongoose.connection.collection('company_connections')
export interface ConnRow { _id: string; tenantId: string; key: string; enabled: boolean; configEnc?: string; tokensEnc?: string; connectedAt?: Date | null; lastTestAt?: Date | null; lastTestOk?: boolean | null; lastMessage?: string | null; meta?: Record<string, unknown>; updatedAt: Date }

let ready: Promise<unknown> | null = null
const indexes = () => (ready ??= col().createIndex({ tenantId: 1, key: 1 }, { unique: true }).catch((e) => { ready = null; throw e }))

export async function getConn(tenantId: string, key: string): Promise<ConnRow | null> { await indexes(); return (await col().findOne({ tenantId, key } as any)) as ConnRow | null }
export async function listConns(tenantId: string): Promise<ConnRow[]> { await indexes(); return (await col().find({ tenantId } as any).toArray()) as unknown as ConnRow[] }
async function upsert(tenantId: string, key: string, set: Record<string, unknown>) {
  await indexes()
  await col().updateOne({ tenantId, key } as any, { $set: { ...set, updatedAt: new Date() }, $setOnInsert: { _id: crypto.randomUUID(), ...('enabled' in set ? {} : { enabled: false }) } } as any, { upsert: true })
}
export const configOf = (c: ConnRow | null): Record<string, string> => { try { return c?.configEnc ? JSON.parse(decryptField(c.configEnc)) : {} } catch { return {} } }
export const tokensOf = (c: ConnRow | null): ErpTokens | null => { try { return c?.tokensEnc ? JSON.parse(decryptField(c.tokensEnc)) : null } catch { return null } }
export const saveConfig = (t: string, k: string, cfg: Record<string, string>) => upsert(t, k, { configEnc: encryptField(JSON.stringify(cfg)) })
export const saveTokens = (t: string, k: string, tok: ErpTokens, meta?: Record<string, unknown>) => upsert(t, k, { tokensEnc: encryptField(JSON.stringify(tok)), connectedAt: new Date(), ...(meta && { meta }) })
export const setEnabled = (t: string, k: string, enabled: boolean) => upsert(t, k, { enabled })
export const recordTest = (t: string, k: string, ok: boolean, message: string) => upsert(t, k, { lastTestAt: new Date(), lastTestOk: ok, lastMessage: message.slice(0, 300) })
export async function disconnect(t: string, k: string) { await indexes(); await col().deleteOne({ tenantId: t, key: k } as any) }
// The accounting system this company has switched on, if any (only one at a time)
export async function activeErp(tenantId: string): Promise<ConnRow | null> {
  await indexes()
  return (await col().findOne({ tenantId, enabled: true, key: { $in: ['quickbooks', 'xero', 'zoho', 'sage'] }, tokensEnc: { $exists: true } } as any)) as ConnRow | null
}
export async function activeSms(tenantId: string): Promise<ConnRow | null> {
  await indexes()
  return (await col().findOne({ tenantId, enabled: true, key: { $in: ['africastalking', 'twilio'] }, configEnc: { $exists: true } } as any)) as ConnRow | null
}
