import type { Journal } from '../../modules/accounting/accounting.service'
import type { ErpAccount, ErpConnector, ErpTokens, Fetch } from './types'

// Sage Business Cloud Accounting, API v3.1. Docs: https://developer.sage.com/accounting (guides: authenticating, concepts/multi_business, concepts/journals).
const API = 'https://api.accounting.sage.com/v3.1'
const AUTH = 'https://www.sageone.com/oauth2/auth/central' // filter=apiv3.1 per the authentication guide
const TOKEN = 'https://oauth.accounting.sage.com/token' // v3.1 token endpoint per the migration guide
const SCOPE = 'full_access' // docs list readonly | full_access; posting journals needs full_access

const cents = (n: number) => Math.round(Number(n) * 100)
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase()

// Sage answers errors as an array of { $severity, $dataCode, $message, $source } // UNVERIFIED: exact error body shape
function apiError(status: number, body: any): Error {
  const list = Array.isArray(body) ? body : Array.isArray(body?.errors) ? body.errors : []
  const msg = list.map((e: any) => e?.$message).filter(Boolean).join('; ') || body?.error_description || body?.error || 'request failed'
  return new Error(`Sage API error ${status}: ${msg}`)
}
async function readJson(r: Response): Promise<any> { try { return await r.json() } catch { return null } }

async function tokenCall(form: Record<string, string>, f: Fetch): Promise<ErpTokens> {
  const r = await f(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams({ client_id: process.env.SAGE_CLIENT_ID ?? '', client_secret: process.env.SAGE_CLIENT_SECRET ?? '', ...form }).toString() })
  const b = await readJson(r)
  if (!r.ok || !b?.access_token) throw apiError(r.status, b)
  const t: ErpTokens = { accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: Date.now() + Number(b.expires_in ?? 300) * 1000 }
  const extra: Record<string, string> = {}
  if (b.resource_owner_id) extra.resourceOwnerId = String(b.resource_owner_id) // UNVERIFIED: documented in the v3.0 guide's sample, not confirmed for v3.1
  if (b.refresh_token_expires_in) extra.refreshExpiresAt = String(Date.now() + Number(b.refresh_token_expires_in) * 1000)
  if (Object.keys(extra).length) t.extra = extra
  return t
}

async function call(t: ErpTokens, method: string, path: string, f: Fetch, body?: unknown): Promise<any> {
  const headers: Record<string, string> = { Authorization: `Bearer ${t.accessToken}`, Accept: 'application/json' }
  if (t.tenantRef) headers['X-Business'] = t.tenantRef
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const r = await f(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const b = await readJson(r)
  if (!r.ok) throw apiError(r.status, b)
  return b
}

export const sage: ErpConnector = {
  key: 'sage',
  name: 'Sage Accounting',
  envKeys: ['SAGE_CLIENT_ID', 'SAGE_CLIENT_SECRET'],
  scopes: SCOPE,
  authorizeUrl({ state, redirectUri }) {
    const q = new URLSearchParams({ response_type: 'code', client_id: process.env.SAGE_CLIENT_ID ?? '', redirect_uri: redirectUri, scope: SCOPE, state })
    return `${AUTH}?filter=apiv3.1&${q}`
  },
  async exchangeCode({ code, redirectUri }, f = fetch) {
    const t = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f)
    const bs = (await call(t, 'GET', '/businesses', f))?.$items ?? [] // UNVERIFIED: list wrapper key `$items`
    if (!bs.length) throw new Error('Sage: this login has no business to connect')
    t.tenantRef = String(bs[0].id)
    t.extra = { ...t.extra }
    bs.slice(1).forEach((b: any, i: number) => { t.extra![`business${i + 2}`] = `${b.id}:${b.displayed_as ?? b.name ?? ''}` })
    return t
  },
  async refresh(t, f = fetch) {
    if (!t.refreshToken) throw new Error('Sage: no refresh token, reconnect the company')
    const n = await tokenCall({ grant_type: 'refresh_token', refresh_token: t.refreshToken }, f)
    // refresh tokens rotate: the new one must replace the old
    return { ...n, tenantRef: t.tenantRef, extra: { ...t.extra, ...n.extra } }
  },
  async accounts(t, f = fetch) {
    const out: ErpAccount[] = []
    // UNVERIFIED: paging params page / items_per_page (max 200) and response keys $items / $next
    for (let page = 1; page <= 50; page++) {
      const b = await call(t, 'GET', `/ledger_accounts?items_per_page=200&page=${page}`, f)
      for (const a of b?.$items ?? []) out.push({ id: String(a.id), code: a.nominal_code != null ? String(a.nominal_code) : undefined, name: String(a.displayed_as ?? a.name ?? ''), type: a.ledger_account_type?.id ?? a.ledger_account_type?.displayed_as }) // UNVERIFIED: nominal_code, displayed_as, ledger_account_type shapes
      if (!b?.$next) break
    }
    return out
  },
  async pushJournal(t, j: Journal, f = fetch) {
    const dr = j.lines.reduce((s, l) => s + cents(l.debit), 0), cr = j.lines.reduce((s, l) => s + cents(l.credit), 0)
    if (dr !== cr) throw new Error(`Journal ${j.journalRef} is not balanced (debit ${dr / 100}, credit ${cr / 100})`)
    const accs = await sage.accounts(t, f)
    const missing = new Set<string>()
    const lines = j.lines.map((l) => {
      const a = accs.find((x) => x.code && norm(x.code) === norm(l.accountCode)) ?? accs.find((x) => norm(x.name) === norm(l.accountName))
      if (!a) { missing.add(`${l.accountCode} ${l.accountName}`.trim()); return null }
      return { ledger_account_id: a.id, debit: cents(l.debit) / 100, credit: cents(l.credit) / 100, details: l.description }
    })
    if (missing.size) throw new Error(`Sage: these accounts were not found, create them in Sage or map them: ${[...missing].join(', ')}`)
    const b = await call(t, 'POST', '/journals', f, { journal: { date: j.date, reference: j.journalRef, description: `Payroll ${j.periodStart} to ${j.periodEnd}`, journal_lines: lines } })
    return { reference: String(b?.transaction?.displayed_as ?? b?.displayed_as ?? b?.id ?? j.journalRef) } // UNVERIFIED: response shape
  },
}

if (require.main === module) {
  process.env.SAGE_CLIENT_ID = 'cid'; process.env.SAGE_CLIENT_SECRET = 'sec'
  const calls: { url: string; init: any }[] = []
  let refreshN = 0
  const res = (b: any, status = 200) => ({ ok: status < 400, status, json: async () => b }) as any
  const fake: Fetch = (async (url: any, init: any = {}) => {
    const u = String(url); calls.push({ url: u, init })
    if (u === TOKEN) return init.body.includes('refresh_token') ? res({ access_token: 'a2', refresh_token: 'r' + ++refreshN, expires_in: 300 }) : res({ access_token: 'a1', refresh_token: 'r0', expires_in: 300, resource_owner_id: 'ro1', refresh_token_expires_in: 2678400 })
    if (u.endsWith('/businesses')) return res({ $items: [{ id: 'B1', displayed_as: 'One' }, { id: 'B2', displayed_as: 'Two' }] })
    if (u.includes('/ledger_accounts')) return res({ $items: [{ id: 'L1', nominal_code: 5000, displayed_as: 'Salaries (5000)' }, { id: 'L2', nominal_code: 2100, displayed_as: 'Net pay' }], $next: null })
    if (u.endsWith('/journals')) return init.body.includes('MISSING') ? res([{ $severity: 'error', $message: 'bad' }], 422) : res({ id: 'J9', transaction: { displayed_as: 'JNL-1' } }, 201)
    return res({}, 404)
  }) as any
  const j = (code: string): Journal => ({ journalRef: 'PAY-1', date: '2026-12-31', periodStart: '2026-12-01', periodEnd: '2026-12-31', currency: 'ZMW', company: 'X', splitBy: 'none', totals: { debit: 10, credit: 10 }, source: { system: 'MarichiHR', payrollCycleId: 'c', payslips: 1 },
    lines: [{ accountKey: 'k', accountCode: code, accountName: 'x', description: 'Pay', debit: 10, credit: 0, dimension: null }, { accountKey: 'k2', accountCode: '2100', accountName: 'Net pay', description: 'Net', debit: 0, credit: 10, dimension: null }] })
  ;(async () => {
    const url = sage.authorizeUrl({ state: 'S', redirectUri: 'https://x/cb' })
    console.assert(url.startsWith(AUTH) && url.includes('state=S') && url.includes('client_id=cid') && url.includes('scope=full_access'), 'authorizeUrl')
    const t = await sage.exchangeCode({ code: 'c', redirectUri: 'https://x/cb', query: {} }, fake)
    console.assert(t.accessToken === 'a1' && t.refreshToken === 'r0' && t.extra?.resourceOwnerId === 'ro1', 'exchangeCode')
    console.assert(t.tenantRef === 'B1' && t.extra?.business2 === 'B2:Two', 'business lookup')
    const t2 = await sage.refresh(t, fake)
    console.assert(t2.refreshToken === 'r1' && t2.tenantRef === 'B1' && t2.accessToken === 'a2', 'refresh rotation')
    const accs = await sage.accounts(t2, fake)
    console.assert(accs.length === 2 && accs[0].code === '5000' && accs[0].id === 'L1', 'accounts mapping')
    const r = await sage.pushJournal(t2, j('5000'), fake)
    const post = calls.filter((c) => c.url.endsWith('/journals')).pop()!
    const body = JSON.parse(post.init.body).journal
    console.assert(r.reference === 'JNL-1' && post.init.headers['X-Business'] === 'B1' && body.journal_lines[0].ledger_account_id === 'L1' && body.journal_lines[1].credit === 10 && body.reference === 'PAY-1', 'pushJournal body')
    let err = ''; try { await sage.pushJournal(t2, j('9999'), fake) } catch (e: any) { err = e.message }
    console.assert(err.includes('9999'), 'missing-account error')
    console.assert(!JSON.stringify(err).includes('a2'), 'no token in error')
    console.log('sage self-check done')
  })()
}
