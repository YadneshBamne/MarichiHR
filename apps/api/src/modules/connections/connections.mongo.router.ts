import crypto from 'crypto'
import { Router } from 'express'
import { z } from 'zod'
import { authenticate } from '../../middleware/auth.middleware'
import { validate } from '../../middleware/validate.middleware'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { AppError } from '../../shared/utils/AppError'
import { AuditLog, User } from '../../infrastructure/mongo/mongo'
import { catalog, erpOf, smsOf } from '../../integrations/connections/registry'
import { tokensOf, configOf, disconnect, getConn, listConns, recordTest, saveConfig, saveTokens, setEnabled } from '../../integrations/connections/store.mongo'
import { freshTokens } from '../../integrations/connections/erp-push.mongo'

// Settings > Connections: each company chooses which outside services it uses and signs in to them. MongoDB API only.
export const connectionsRouter = Router()
export const connectionsCallbackRouter = Router() // the accounting vendor sends the browser back here (no sign-in header on a redirect)
const secret = () => { const s = process.env.JWT_ACCESS_SECRET; if (!s) throw new Error('JWT_ACCESS_SECRET is not set'); return s }
const apiBase = (req: any) => (process.env.API_PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')
const redirectUri = (req: any) => `${apiBase(req)}/api/v1/connections/callback`
const webBase = () => (process.env.APP_URL || process.env.CLIENT_URL || '').replace(/\/$/, '')
const ok = (res: any, data: unknown) => res.json({ success: true, data })
const key = z.object({ key: z.string().regex(/^[a-z]{3,20}$/) })
const item = (k: string) => { const i = catalog().find((x) => x.key === k); if (!i) throw new AppError('Unknown connection', 404); return i }

// Tell QuickBooks or Xero that the stored sign-in is finished, so it stops working there too (their documented revoke calls). Best effort: a failure never blocks disconnecting.
async function revokeAtVendor(key: string, refreshToken?: string) {
  if (!refreshToken) return
  const id = process.env[key === 'quickbooks' ? 'QUICKBOOKS_CLIENT_ID' : 'XERO_CLIENT_ID'], sec = process.env[key === 'quickbooks' ? 'QUICKBOOKS_CLIENT_SECRET' : 'XERO_CLIENT_SECRET']
  if (!id || !sec || !['quickbooks', 'xero'].includes(key)) return
  const auth = 'Basic ' + Buffer.from(`${id}:${sec}`).toString('base64')
  try {
    if (key === 'quickbooks') await fetch('https://developer.api.intuit.com/v2/oauth2/tokens/revoke', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ token: refreshToken }), signal: AbortSignal.timeout(8000) })
    else await fetch('https://identity.xero.com/connect/revocation', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(8000) })
  } catch { /* the stored tokens are deleted either way */ }
}

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const sign = (p: string) => crypto.createHmac('sha256', secret()).update('conn:' + p).digest('base64url')
const makeState = (o: { t: string; u: string; k: string }) => { const p = b64({ ...o, exp: Date.now() + 10 * 60000 }); return `${p}.${sign(p)}` }
export function readState(s: string): { t: string; u: string; k: string } | null {
  const [p, sig] = String(s).split('.')
  if (!p || !sig || sig.length !== sign(p).length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(p)))) return null
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null } catch { return null }
}

connectionsRouter.use(authenticate)
connectionsRouter.use((req, _res, next) => { if (!req.user!.roleIds.some((r: string) => ['system_admin', 'payroll_admin'].includes(r))) return next(new AppError('Only a System admin or Payroll admin can manage connections', 403)); next() })

connectionsRouter.get('/', asyncHandler(async (req, res) => {
  const rows = new Map((await listConns(req.user!.tenantId)).map((r) => [r.key, r]))
  ok(res, {
    redirectUri: redirectUri(req),
    items: catalog().map((c) => {
      const r = rows.get(c.key) ?? null, cfg = configOf(r)
      return { ...c, platformReady: !c.envKeys || (c.envKeys.length > 0 && c.envKeys.every((e) => !!process.env[e])), connected: c.mode === 'oauth' ? !!r?.tokensEnc : Object.keys(cfg).length > 0, enabled: !!r?.enabled,
        values: Object.fromEntries((c.fields ?? []).map((f) => [f.key, f.secret ? (cfg[f.key] ? '••••••••' : '') : cfg[f.key] ?? ''])), lastTestAt: r?.lastTestAt ?? null, lastTestOk: r?.lastTestOk ?? null, lastMessage: r?.lastMessage ?? null, connectedAt: r?.connectedAt ?? null }
    }),
  })
}))

// Typed keys (SMS providers): a blank secret keeps the saved one
connectionsRouter.put('/:key/config', validate(z.object({ params: key, body: z.object({ config: z.record(z.string(), z.string().max(300)) }).strict() })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const c = item(String(req.params.key))
  if (c.mode !== 'fields') throw new AppError('This one is connected by signing in, not by typing keys', 400)
  const old = configOf(await getConn(tenantId, c.key)), next: Record<string, string> = {}
  for (const f of c.fields ?? []) { const v = (req.body.config[f.key] ?? '').trim(); next[f.key] = f.secret && (!v || v.startsWith('••')) ? old[f.key] ?? '' : v; if (f.required && !next[f.key]) throw new AppError(`${f.label} is needed`, 400) }
  await saveConfig(tenantId, c.key, next)
  await AuditLog.create({ tenantId, userId, action: 'CONNECTION_SAVED', entityType: 'connection', entityId: c.key })
  ok(res, { saved: true })
}))

// Accounting systems: start the sign-in at the vendor
connectionsRouter.post('/:key/connect', validate(z.object({ params: key })), asyncHandler(async (req, res) => {
  const c = item(String(req.params.key)), erp = erpOf(c.key)
  if (c.mode !== 'oauth' || !erp) throw new AppError('This connection cannot be started here', 400)
  const missing = erp.envKeys.filter((e) => !process.env[e])
  if (missing.length) throw new AppError(`${erp.name} is not set up on this server yet. Ask whoever looks after the system to add the ${erp.name} app keys.`, 409)
  ok(res, { url: erp.authorizeUrl({ state: makeState({ t: req.user!.tenantId, u: req.user!.userId, k: c.key }), redirectUri: redirectUri(req) }) })
}))
connectionsCallbackRouter.get('/callback', asyncHandler(async (req, res) => {
  const q = req.query as Record<string, string>
  const st = readState(q.state)
  const back = (p: string) => res.redirect(`${webBase()}/settings/connections?${p}`)
  if (!st) return back('error=' + encodeURIComponent('That sign-in link expired. Please try again.'))
  const erp = erpOf(st.k)
  if (!erp || q.error || !q.code) return back(`error=${encodeURIComponent(q.error_description || q.error || 'The accounting system did not confirm the sign-in.')}`)
  // the person who started this must still be an active admin when the vendor sends them back
  const starter: any = await User.findOne({ _id: st.u, tenantId: st.t, active: true }).select('userRoles').lean()
  if (!starter || !(starter.userRoles ?? []).some((r: any) => ['system_admin', 'payroll_admin'].includes(r.roleName))) return back('error=' + encodeURIComponent('The person who started this sign-in no longer has access. Please start again.'))
  try {
    const tokens = await erp.exchangeCode({ code: q.code, redirectUri: redirectUri(req), query: q })
    await saveTokens(st.t, st.k, tokens)
    await setEnabled(st.t, st.k, true)
    // one accounting system at a time: connecting this one switches the others off
    for (const other of ['quickbooks', 'xero', 'zoho', 'sage'].filter((x) => x !== st.k)) if ((await getConn(st.t, other))?.enabled) await setEnabled(st.t, other, false)
    await AuditLog.create({ tenantId: st.t, userId: st.u, action: 'CONNECTION_CONNECTED', entityType: 'connection', entityId: st.k })
    back('connected=' + st.k)
  } catch (e: any) { back('error=' + encodeURIComponent(`Could not finish connecting ${erp.name}: ${String(e?.message ?? e).slice(0, 160)}`)) }
}))

connectionsRouter.post('/:key/enable', validate(z.object({ params: key, body: z.object({ enabled: z.boolean() }).strict() })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const c = item(String(req.params.key)), conn = await getConn(tenantId, c.key)
  if (req.body.enabled && !(c.mode === 'oauth' ? conn?.tokensEnc : conn?.configEnc)) throw new AppError('Connect it first', 409)
  if (req.body.enabled && c.category === 'accounting') for (const other of catalog().filter((x) => x.category === 'accounting' && x.key !== c.key)) if ((await getConn(tenantId, other.key))?.enabled) await setEnabled(tenantId, other.key, false)
  await setEnabled(tenantId, c.key, req.body.enabled)
  await AuditLog.create({ tenantId, userId, action: req.body.enabled ? 'CONNECTION_ENABLED' : 'CONNECTION_DISABLED', entityType: 'connection', entityId: c.key })
  ok(res, { enabled: req.body.enabled })
}))

connectionsRouter.post('/:key/test', validate(z.object({ params: key })), asyncHandler(async (req, res) => {
  const { tenantId } = req.user!
  const c = item(String(req.params.key))
  let result: { ok: boolean; message: string }
  try {
    if (c.mode === 'oauth') { const n = (await erpOf(c.key)!.accounts(await freshTokens(tenantId, c.key))).length; result = { ok: true, message: `Connected. ${n} accounts found in your chart of accounts.` } }
    else { const p = smsOf(c.key)!; result = await p.test(configOf(await getConn(tenantId, c.key))) }
  } catch (e: any) { result = { ok: false, message: String(e?.message ?? e).slice(0, 240) } }
  await recordTest(tenantId, c.key, result.ok, result.message)
  ok(res, result)
}))

connectionsRouter.get('/:key/accounts', validate(z.object({ params: key })), asyncHandler(async (req, res) => {
  const c = item(String(req.params.key))
  if (c.mode !== 'oauth') throw new AppError('Only accounting systems have a chart of accounts', 400)
  ok(res, await erpOf(c.key)!.accounts(await freshTokens(req.user!.tenantId, c.key)))
}))

connectionsRouter.delete('/:key', validate(z.object({ params: key })), asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.user!
  const c = item(String(req.params.key))
  if (c.mode === 'oauth') await revokeAtVendor(c.key, tokensOf(await getConn(tenantId, c.key))?.refreshToken)
  await disconnect(tenantId, c.key)
  await AuditLog.create({ tenantId, userId, action: 'CONNECTION_REMOVED', entityType: 'connection', entityId: c.key })
  ok(res, { removed: true })
}))
