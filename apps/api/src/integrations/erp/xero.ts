import type { ErpAccount, ErpConnector, ErpTokens, Fetch } from './types'
import type { Journal } from '../../modules/accounting/accounting.service'

// Xero Accounting API connector. Docs: https://developer.xero.com/documentation/guides/oauth2/auth-flow/ ,
// https://developer.xero.com/documentation/guides/oauth2/scopes/ , https://developer.xero.com/documentation/api/accounting/accounts ,
// https://developer.xero.com/documentation/api/accounting/manualjournals

// Journals land as DRAFT so a person reviews and posts them inside Xero. Change to 'POSTED' to post straight away.
const JOURNAL_STATUS: 'DRAFT' | 'POSTED' = 'DRAFT'

const AUTH_URL = 'https://login.xero.com/identity/connect/authorize' // UNVERIFIED: page body not readable by the fetch tool; value from memory of the auth-flow guide
const TOKEN_URL = 'https://identity.xero.com/connect/token' // UNVERIFIED: as above
const CONNECTIONS_URL = 'https://api.xero.com/connections' // UNVERIFIED: as above
const API = 'https://api.xero.com/api.xro/2.0' // UNVERIFIED: as above
// Granular scopes (apps created on or after 2026-03-02 cannot use the broad accounting.settings / accounting.transactions).
// UNVERIFIED: names confirmed only through search snippets of the official scopes page; the page itself could not be read in full.
const SCOPES = 'openid offline_access accounting.settings.read accounting.manualjournals'

const env = (k: string) => {
  const v = process.env[k]
  if (!v) throw new Error(`${k} is not set on the server`)
  return v
}
const basic = () => 'Basic ' + Buffer.from(`${env('XERO_CLIENT_ID')}:${env('XERO_CLIENT_SECRET')}`).toString('base64')
const cents = (n: number) => Math.round(Number(n) * 100)

async function fail(r: Response, what: string): Promise<never> {
  let msg = ''
  try {
    const j: any = await r.json()
    const v = (j?.Elements ?? []).flatMap((e: any) => (e.ValidationErrors ?? []).map((x: any) => x.Message)) // UNVERIFIED: ValidationErrors shape from memory
    msg = v.length ? v.join('; ') : j?.Message ?? j?.error_description ?? j?.error ?? j?.Detail ?? JSON.stringify(j).slice(0, 300)
  } catch { /* body not JSON */ }
  throw new Error(`Xero ${what} failed (HTTP ${r.status})${msg ? ': ' + msg : ''}`)
}

async function token(body: Record<string, string>, f: Fetch, what: string) {
  const r = await f(TOKEN_URL, { method: 'POST', headers: { Authorization: basic(), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() })
  if (!r.ok) await fail(r, what)
  const j: any = await r.json()
  return { accessToken: j.access_token as string, refreshToken: j.refresh_token as string | undefined, expiresAt: Date.now() + Number(j.expires_in ?? 1800) * 1000 }
}

const api = (t: ErpTokens, h: Record<string, string> = {}) => ({ Authorization: `Bearer ${t.accessToken}`, 'xero-tenant-id': t.tenantRef ?? '', Accept: 'application/json', ...h })

async function listAccounts(t: ErpTokens, f: Fetch): Promise<ErpAccount[]> {
  const r = await f(`${API}/Accounts`, { headers: api(t) })
  if (!r.ok) await fail(r, 'accounts')
  const j: any = await r.json()
  return (j.Accounts ?? []).map((a: any) => ({ id: a.AccountID, code: a.Code, name: a.Name, type: a.Type }))
}

export const xero: ErpConnector = {
  key: 'xero',
  name: 'Xero',
  envKeys: ['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET'],
  scopes: SCOPES,
  authorizeUrl: ({ state, redirectUri }) =>
    `${AUTH_URL}?` + new URLSearchParams({ response_type: 'code', client_id: env('XERO_CLIENT_ID'), redirect_uri: redirectUri, scope: SCOPES, state }).toString(),

  async exchangeCode({ code, redirectUri }, f = fetch) {
    const t: ErpTokens = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f, 'sign-in')
    const r = await f(CONNECTIONS_URL, { headers: { Authorization: `Bearer ${t.accessToken}`, Accept: 'application/json' } })
    if (!r.ok) await fail(r, 'connections lookup')
    const orgs = (await r.json()) as any[]
    if (!orgs.length) throw new Error('Xero did not return any connected organisation; choose one on the Xero consent screen and try again')
    t.tenantRef = orgs[0].tenantId
    t.extra = { tenantName: String(orgs[0].tenantName ?? '') }
    if (orgs.length > 1) t.extra.otherOrganisations = orgs.slice(1).map((o) => o.tenantName).join(', ')
    return t
  },

  async refresh(t, f = fetch) {
    if (!t.refreshToken) throw new Error('Xero needs to be reconnected: no refresh token stored')
    const n = await token({ grant_type: 'refresh_token', refresh_token: t.refreshToken }, f, 'token refresh')
    // refresh tokens rotate: always keep the new one (fall back to the old only if Xero sent none)
    return { ...t, ...n, refreshToken: n.refreshToken ?? t.refreshToken }
  },

  accounts: (t, f = fetch) => listAccounts(t, f),

  async pushJournal(t, j: Journal, f = fetch) {
    if (cents(j.totals.debit) !== cents(j.totals.credit)) throw new Error('The journal does not balance, so it was not sent to Xero')
    const net = j.lines.reduce((s, l) => s + cents(l.debit) - cents(l.credit), 0)
    if (net !== 0) throw new Error('The journal lines do not balance, so the journal was not sent to Xero')
    const have = new Set((await listAccounts(t, f)).map((a) => a.code).filter(Boolean))
    const missing = [...new Set(j.lines.map((l) => l.accountCode).filter((c) => !have.has(c)))]
    if (missing.length) throw new Error(`These account codes do not exist in Xero: ${missing.join(', ')}. Add them in Xero (Chart of accounts) or change the mapping in MarichiHR.`)
    const body = {
      Narration: `Payroll ${j.journalRef} - ${j.company}`.slice(0, 255), // UNVERIFIED: Narration length limit not confirmed
      Date: j.date,
      Status: JOURNAL_STATUS,
      JournalLines: j.lines.map((l) => ({ LineAmount: (cents(l.debit) - cents(l.credit)) / 100, AccountCode: l.accountCode, Description: l.description })), // debit +, credit -
    }
    const r = await f(`${API}/ManualJournals`, { method: 'POST', headers: api(t, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) })
    if (!r.ok) await fail(r, 'journal')
    const out: any = await r.json()
    const m = out.ManualJournals?.[0]
    return { reference: String(m?.ManualJournalID ?? j.journalRef) }
  },
}

if (require.main === module) {
  process.env.XERO_CLIENT_ID = 'cid'; process.env.XERO_CLIENT_SECRET = 'sec'
  const ok = (b: unknown, s = 200): Response => new Response(JSON.stringify(b), { status: s })
  const calls: { url: string; init?: RequestInit }[] = []
  let sent: any
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === TOKEN_URL) return ok({ access_token: 'A' + calls.length, refresh_token: 'R' + calls.length, expires_in: 1800 })
    if (url === CONNECTIONS_URL) return ok([{ tenantId: 'T1', tenantName: 'Org One' }, { tenantId: 'T2', tenantName: 'Org Two' }])
    if (url.endsWith('/Accounts')) return ok({ Accounts: [{ AccountID: 'a1', Code: '5000', Name: 'Salaries', Type: 'EXPENSE' }, { AccountID: 'a2', Code: '2100', Name: 'Payable', Type: 'CURRLIAB' }] })
    if (url.endsWith('/ManualJournals')) { sent = JSON.parse(String(init!.body)); return ok({ ManualJournals: [{ ManualJournalID: 'MJ1' }] }) }
    return ok({}, 404)
  }) as unknown as Fetch
  const line = (accountCode: string, debit: number, credit: number) => ({ accountKey: 'k', accountCode, accountName: 'n', description: 'd', debit, credit, dimension: null })
  const jr = (lines: any[]): Journal => ({ journalRef: 'PAY-2026-12', date: '2026-12-31', periodStart: '2026-12-01', periodEnd: '2026-12-31', currency: 'ZMW', company: 'ABCD Inc', splitBy: 'none', lines, totals: { debit: 100.1, credit: 100.1 }, source: { system: 'MarichiHR', payrollCycleId: 'c', payslips: 1 } })

  const u = new URL(xero.authorizeUrl({ state: 'S', redirectUri: 'https://x/cb' }))
  console.assert(u.host === 'login.xero.com' && u.searchParams.get('state') === 'S' && u.searchParams.get('scope')!.includes('offline_access') && u.searchParams.get('client_id') === 'cid', 'authorizeUrl')
  ;(async () => {
    const t = await xero.exchangeCode({ code: 'c', redirectUri: 'https://x/cb', query: {} }, fake)
    console.assert(t.tenantRef === 'T1' && t.extra?.otherOrganisations === 'Org Two' && t.refreshToken === 'R1', 'exchangeCode')
    console.assert((calls[0].init!.headers as any).Authorization === 'Basic ' + Buffer.from('cid:sec').toString('base64'), 'basic auth')
    const t2 = await xero.refresh(t, fake)
    console.assert(t2.refreshToken !== t.refreshToken && t2.tenantRef === 'T1', 'refresh rotation')
    const acc = await xero.accounts(t2, fake)
    console.assert(acc.length === 2 && acc[0].code === '5000' && acc[0].id === 'a1' && acc[1].type === 'CURRLIAB', 'accounts')
    const res = await xero.pushJournal(t2, jr([line('5000', 100.1, 0), line('2100', 0, 100.1)]), fake)
    console.assert(res.reference === 'MJ1' && sent.Status === 'DRAFT' && sent.Narration.includes('PAY-2026-12') && sent.Narration.includes('ABCD Inc') && sent.JournalLines[0].LineAmount === 100.1 && sent.JournalLines[1].LineAmount === -100.1 && sent.Date === '2026-12-31', 'journal body')
    let msg = ''
    try { await xero.pushJournal(t2, jr([line('5000', 100.1, 0), line('9999', 0, 100.1)]), fake) } catch (e: any) { msg = e.message }
    console.assert(msg.includes('9999') && !msg.includes('5000'), 'missing code error')
    msg = ''
    try { await xero.pushJournal(t2, jr([line('5000', 100.1, 0), line('2100', 0, 50)]), fake) } catch (e: any) { msg = e.message }
    console.assert(msg.includes('balance'), 'unbalanced')
    console.log('xero self-check done')
  })()
}
