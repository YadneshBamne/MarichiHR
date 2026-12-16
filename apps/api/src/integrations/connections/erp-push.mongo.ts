import crypto from 'crypto'
import mongoose from 'mongoose'
import { activeErp, getConn, saveTokens, tokensOf } from './store.mongo'
import { erpOf } from './registry'
import type { ErpTokens } from '../erp/types'
import type { Journal } from '../../modules/accounting/accounting.service'

// Tokens a few minutes from expiry are renewed first (and the new ones kept: Xero, QuickBooks and Sage replace the refresh token each time)
export async function freshTokens(tenantId: string, key: string): Promise<ErpTokens> {
  const conn = await getConn(tenantId, key)
  const c = erpOf(key)
  let t = tokensOf(conn)
  if (!c || !t) throw new Error('This accounting system is not connected yet')
  if (t.expiresAt && t.expiresAt - Date.now() < 120_000 && t.refreshToken) { t = await c.refresh(t); await saveTokens(tenantId, key, t) }
  return t
}

// Sends one payroll journal to the company's own accounting system. Returns null when the company has none switched on (the caller then uses the signed webhook).
export async function pushToErp(tenantId: string, j: Journal, actorUserId: string | null, cycleId: string) {
  const conn = await activeErp(tenantId)
  if (!conn) return null
  const c = erpOf(conn.key)!
  let reference = '', error: string | null = null
  try { reference = (await c.pushJournal(await freshTokens(tenantId, conn.key), j)).reference } catch (e: any) { error = String(e?.message || e).slice(0, 300) }
  await mongoose.connection.collection('audit_logs').insertOne({ _id: crypto.randomUUID(), tenantId, userId: actorUserId, action: error ? 'PAYROLL_JOURNAL_PUSH_FAILED' : 'PAYROLL_JOURNAL_PUSHED', entityType: 'payroll_cycle', entityId: cycleId, newValue: { provider: conn.key, reference, error }, createdAt: new Date() } as any)
  if (error) throw new Error(`${c.name} did not accept the journal: ${error}`)
  return { pushed: true as const, provider: conn.key, name: c.name, reference, journalRef: j.journalRef }
}
