import type { ErpAccount, ErpConnector, ErpTokens, Fetch } from './types'

// Zoho Books (API v3). Docs: https://www.zoho.com/books/api/v3/ and https://www.zoho.com/accounts/protocol/oauth/multi-dc.html
// Data centre keys -> Zoho accounts server (OAuth) and API suffix (Books base is https://www.zohoapis.<suffix>/books/v3).
const DC: Record<string, { accounts: string; api: string }> = {
  com: { accounts: 'https://accounts.zoho.com', api: 'com' },
  eu: { accounts: 'https://accounts.zoho.eu', api: 'eu' },
  in: { accounts: 'https://accounts.zoho.in', api: 'in' },
  'com.au': { accounts: 'https://accounts.zoho.com.au', api: 'com.au' },
  au: { accounts: 'https://accounts.zoho.com.au', api: 'com.au' },
  jp: { accounts: 'https://accounts.zoho.jp', api: 'jp' },
  ca: { accounts: 'https://accounts.zohocloud.ca', api: 'ca' },
  sa: { accounts: 'https://accounts.zoho.sa', api: 'sa' },
  'com.cn': { accounts: 'https://accounts.zoho.com.cn', api: 'com.cn' }, // UNVERIFIED: accounts.zoho.com.cn is not in the multi-DC table (the Books API domain list has .com.cn)
  cn: { accounts: 'https://accounts.zoho.com.cn', api: 'com.cn' }, // UNVERIFIED: see above
}
const SCOPES = 'ZohoBooks.accountants.READ,ZohoBooks.accountants.CREATE,ZohoBooks.settings.READ'
const cents = (n: number) => Math.round(Number(n) * 100)

function zohoError(what: string, status: number, body: any): Error {
  const msg = body && typeof body === 'object' && body.message ? ` ${body.code ?? ''} ${body.message}` : body?.error ? ` ${body.error}` : ''
  return new Error(`Zoho ${what} failed (HTTP ${status}).${msg}`.replace(/\s+/g, ' ').trim())
}
async function readJson(r: Response): Promise<any> { try { return await r.json() } catch { return null } }

// Books API base from the accounts server stored at connect time (".../accounts.zoho.in" -> zohoapis.in).
function apiBase(t: ErpTokens): string {
  if (t.extra?.apiBase) return t.extra.apiBase
  const acc = t.extra?.accountsUrl || 'https://accounts.zoho.com'
  const host = new URL(acc).hostname // accounts.zoho.in / accounts.zohocloud.ca
  const suffix = host.replace(/^accounts\.zoho(cloud)?\./, '')
  return `https://www.zohoapis.${suffix}/books/v3`
}

async function tokenCall(accountsUrl: string, params: Record<string, string>, f: Fetch, what: string) {
  // Zoho accepts the params as a form body (access-token docs show a query string; the refresh docs list form data too).
  const r = await f(`${accountsUrl}/oauth/v2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })
  const b = await readJson(r)
  if (!r.ok || !b || b.error || !b.access_token) throw zohoError(what, r.status, b)
  return b
}

async function call(t: ErpTokens, path: string, f: Fetch, init: { method?: string; body?: unknown } = {}, query: Record<string, string> = {}) {
  const q = new URLSearchParams({ ...query, ...(t.tenantRef && path !== '/organizations' ? { organization_id: t.tenantRef } : {}) })
  const r = await f(`${apiBase(t)}${path}${q.toString() ? '?' + q : ''}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Zoho-oauthtoken ${t.accessToken}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const b = await readJson(r)
  // Zoho puts code/message in the body; code 0 is success (docs example), so a non-zero code is an error even on HTTP 200.
  if (!r.ok || (b && typeof b.code === 'number' && b.code !== 0)) throw zohoError(path, r.status, b)
  return b
}

export const zoho: ErpConnector = {
  key: 'zoho',
  name: 'Zoho Books',
  envKeys: ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET'],
  scopes: SCOPES,
  // `dc` is an optional extra choice (com, eu, in, com.au, jp, ca, sa, com.cn); ZOHO_ACCOUNTS_URL overrides everything.
  authorizeUrl(a: { state: string; redirectUri: string; dc?: string }) {
    const base = process.env.ZOHO_ACCOUNTS_URL || DC[a.dc || 'com']?.accounts || DC.com.accounts
    const q = new URLSearchParams({ client_id: process.env.ZOHO_CLIENT_ID ?? '', response_type: 'code', redirect_uri: a.redirectUri, scope: SCOPES, access_type: 'offline', prompt: 'consent', state: a.state })
    return `${base.replace(/\/$/, '')}/oauth/v2/auth?${q}`
  },
  async exchangeCode(a, f: Fetch = fetch) {
    // The callback carries accounts-server (and location): the token request must go to that data centre.
    const accountsUrl = (a.query['accounts-server'] || process.env.ZOHO_ACCOUNTS_URL || DC[a.query.location]?.accounts || DC.com.accounts).replace(/\/$/, '')
    const b = await tokenCall(accountsUrl, { grant_type: 'authorization_code', client_id: process.env.ZOHO_CLIENT_ID ?? '', client_secret: process.env.ZOHO_CLIENT_SECRET ?? '', redirect_uri: a.redirectUri, code: a.code }, f, 'sign-in')
    const dc = DC[a.query.location]
    const t: ErpTokens = {
      accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: Date.now() + (Number(b.expires_in) || 3600) * 1000,
      extra: { accountsUrl, ...(a.query.location ? { location: a.query.location } : {}), ...(b.api_domain ? { apiDomain: String(b.api_domain) } : {}), ...(dc ? { apiBase: `https://www.zohoapis.${dc.api}/books/v3` } : {}) },
    }
    // UNVERIFIED: token api_domain (docs example https://api.zoho.com) differs from the Books base (www.zohoapis.<dc>/books/v3), so the Books base is derived from the data centre.
    const o = await call(t, '/organizations', f)
    const orgs: any[] = o?.organizations ?? []
    if (!orgs.length) throw new Error('Zoho connected, but no Zoho Books organization was found for this login.')
    t.tenantRef = String(orgs[0].organization_id)
    orgs.slice(1).forEach((x, i) => { t.extra![`org${i + 2}`] = `${x.organization_id}: ${x.name}` })
    t.extra!.orgName = String(orgs[0].name ?? '')
    return t
  },
  async refresh(t, f: Fetch = fetch) {
    const accountsUrl = t.extra?.accountsUrl || process.env.ZOHO_ACCOUNTS_URL || DC.com.accounts
    const b = await tokenCall(accountsUrl, { grant_type: 'refresh_token', client_id: process.env.ZOHO_CLIENT_ID ?? '', client_secret: process.env.ZOHO_CLIENT_SECRET ?? '', refresh_token: t.refreshToken ?? '' }, f, 'token refresh')
    // The refresh token does not rotate: keep the one we have.
    return { ...t, accessToken: b.access_token, expiresAt: Date.now() + (Number(b.expires_in) || 3600) * 1000 }
  },
  async accounts(t, f: Fetch = fetch): Promise<ErpAccount[]> {
    const out: ErpAccount[] = []
    for (let page = 1; page <= 50; page++) {
      const b = await call(t, '/chartofaccounts', f, {}, { page: String(page), per_page: '200' })
      for (const x of b?.chartofaccounts ?? []) out.push({ id: String(x.account_id), code: x.account_code ? String(x.account_code) : undefined, name: String(x.account_name), type: x.account_type })
      if (!b?.page_context?.has_more_page) break // UNVERIFIED: page_context.has_more_page (the fetched docs excerpt was cut before the list response)
    }
    return out
  },
  async pushJournal(t, j, f: Fetch = fetch) {
    const dr = j.lines.reduce((s, l) => s + cents(l.debit), 0), cr = j.lines.reduce((s, l) => s + cents(l.credit), 0)
    if (dr !== cr) throw new Error(`The journal does not balance (debit ${dr / 100}, credit ${cr / 100}); nothing was sent to Zoho Books.`)
    const accts = await zoho.accounts(t, f)
    const byCode = new Map(accts.filter((a) => a.code).map((a) => [a.code!.trim().toLowerCase(), a.id]))
    const byName = new Map(accts.map((a) => [a.name.trim().toLowerCase(), a.id]))
    const missing = new Set<string>()
    const line_items = j.lines.flatMap((l) => {
      const id = byCode.get(String(l.accountCode).trim().toLowerCase()) ?? byName.get(String(l.accountName).trim().toLowerCase())
      if (!id) { missing.add(`${l.accountCode} ${l.accountName}`); return [] }
      const debit = cents(l.debit) > 0
      return [{ account_id: id, debit_or_credit: debit ? 'debit' : 'credit', amount: (debit ? cents(l.debit) : cents(l.credit)) / 100, description: l.description }]
    })
    if (missing.size) throw new Error(`These accounts were not found in Zoho Books: ${[...missing].join('; ')}. Add them there or change the mapping in MarichiHR.`)
    // currency_id is optional in the docs, so the organization's base currency is used.
    const b = await call(t, '/journals', f, { method: 'POST', body: { journal_date: j.date.slice(0, 10), reference_number: j.journalRef, notes: `Payroll ${j.periodStart} to ${j.periodEnd} (${j.company}, ${j.currency})`, line_items } })
    return { reference: String(b?.journal?.journal_id ?? b?.journal?.entry_number ?? j.journalRef) }
  },
}

if (require.main === module) {
  process.env.ZOHO_CLIENT_ID = 'cid'; process.env.ZOHO_CLIENT_SECRET = 'sec'; delete process.env.ZOHO_ACCOUNTS_URL
  const u = (s: string) => new URL(s)
  console.assert(u(zoho.authorizeUrl({ state: 's', redirectUri: 'https://x/cb' })).host === 'accounts.zoho.com', 'default dc')
  const inUrl = u((zoho.authorizeUrl as any)({ state: 's', redirectUri: 'https://x/cb', dc: 'in' }))
  console.assert(inUrl.host === 'accounts.zoho.in' && inUrl.searchParams.get('access_type') === 'offline' && inUrl.searchParams.get('scope')!.includes('ZohoBooks.accountants.CREATE'), 'in dc')
  console.assert(u((zoho.authorizeUrl as any)({ state: 's', redirectUri: 'r', dc: 'ca' })).host === 'accounts.zohocloud.ca', 'ca dc')
  const calls: { url: string; body?: string }[] = []
  let journalCode = 0
  const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
  const fake = (async (url: any, init: any = {}) => {
    const s = String(url); calls.push({ url: s, body: init.body })
    if (s.includes('/oauth/v2/token')) return ok({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, api_domain: 'https://www.zohoapis.in' })
    if (s.includes('/organizations')) return ok({ code: 0, organizations: [{ organization_id: '111', name: 'A Ltd' }, { organization_id: '222', name: 'B Ltd' }] })
    if (s.includes('/chartofaccounts')) return ok({ code: 0, chartofaccounts: [{ account_id: 'a1', account_code: '5000', account_name: 'Salaries', account_type: 'expense' }, { account_id: 'a2', account_name: 'Cash', account_type: 'cash' }], page_context: { has_more_page: false } })
    if (s.includes('/journals')) return journalCode ? ok({ code: journalCode, message: 'Invalid value' }) : ok({ code: 0, journal: { journal_id: 'J1' } }, 201)
    return ok({}, 404)
  }) as unknown as Fetch
  const j: any = { journalRef: 'PAY-1', date: '2026-12-31', periodStart: '2026-12-01', periodEnd: '2026-12-31', currency: 'ZMW', company: 'X', lines: [
    { accountCode: '5000', accountName: 'Salary expense', description: 'Gross', debit: 100.5, credit: 0 }, { accountCode: '9999', accountName: 'cash', description: 'Net', debit: 0, credit: 100.5 }] }
  ;(async () => {
    const t = await zoho.exchangeCode({ code: 'c', redirectUri: 'r', query: { location: 'in', 'accounts-server': 'https://accounts.zoho.in' } }, fake)
    console.assert(calls[0].url === 'https://accounts.zoho.in/oauth/v2/token', 'token goes to the callback accounts-server')
    console.assert(t.extra!.accountsUrl === 'https://accounts.zoho.in' && t.extra!.apiBase === 'https://www.zohoapis.in/books/v3' && t.refreshToken === 'RT', 'domains stored')
    console.assert(t.tenantRef === '111' && t.extra!.org2 === '222: B Ltd', 'organization lookup')
    const a = await zoho.accounts(t, fake)
    console.assert(a.length === 2 && a[0].code === '5000' && a[1].id === 'a2' && calls.at(-1)!.url.includes('organization_id=111'), 'accounts mapping')
    const r = await zoho.pushJournal(t, j, fake)
    const body = JSON.parse(calls.at(-1)!.body!)
    console.assert(r.reference === 'J1' && body.reference_number === 'PAY-1' && body.journal_date === '2026-12-31' && body.line_items[0].debit_or_credit === 'debit' && body.line_items[1].account_id === 'a2' && body.line_items[1].amount === 100.5, 'journal body')
    journalCode = 4
    await zoho.pushJournal(t, j, fake).then(() => console.assert(false, 'expected non-zero code error'), (e) => console.assert(/4 Invalid value/.test(e.message) && !e.message.includes('AT'), 'error on non-zero code'))
    journalCode = 0
    const bad = { ...j, lines: [{ ...j.lines[0], accountCode: '7777', accountName: 'Nope' }, j.lines[1]] }
    await zoho.pushJournal(t, bad, fake).then(() => console.assert(false, 'expected missing'), (e) => console.assert(/7777 Nope/.test(e.message), 'missing account error'))
    await zoho.pushJournal(t, { ...j, lines: [j.lines[0]] }, fake).then(() => console.assert(false, 'expected unbalanced'), (e) => console.assert(/does not balance/.test(e.message), 'unbalanced'))
    const r2 = await zoho.refresh(t, fake)
    console.assert(r2.refreshToken === 'RT' && r2.accessToken === 'AT', 'refresh keeps refresh token')
    console.log('zoho self-check done')
  })()
}
