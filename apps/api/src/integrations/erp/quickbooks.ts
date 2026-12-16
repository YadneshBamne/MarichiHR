import type { ErpAccount, ErpConnector, ErpTokens, Fetch } from './types'
import type { Journal } from '../../modules/accounting/accounting.service'

// QuickBooks Online (Intuit). OAuth2 authorization-code flow + Accounting API v3.
// Docs: developer.intuit.com (OAuth 2.0, JournalEntry, Account, data queries, minor versions). The docs site is a JS app that could not be fetched
// by tool, so endpoint URLs come from Intuit's OpenID discovery document and Intuit's published notices; see the UNVERIFIED markers.
const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2' // from https://developer.api.intuit.com/.well-known/openid_configuration
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer' // same discovery document
const SCOPE = 'com.intuit.quickbooks.accounting' // UNVERIFIED: scope string recalled from Intuit docs, not re-read this session
const MINOR = '75' // Intuit blog: minor versions 1-74 deprecated from 1 Aug 2025; 75 is the floor
const PAGE = 1000 // UNVERIFIED: documented query max page size
const DOCNUMBER_MAX = 21 // UNVERIFIED: JournalEntry.DocNumber max length (QuickBooks docs: 21 characters)

const env = (k: string) => process.env[k] ?? ''
const apiBase = () =>
  env('QUICKBOOKS_ENV') === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com' // UNVERIFIED: host names recalled from docs
const basic = () => 'Basic ' + Buffer.from(`${env('QUICKBOOKS_CLIENT_ID')}:${env('QUICKBOOKS_CLIENT_SECRET')}`).toString('base64')
const cents = (n: number) => Math.round(Number(n) * 100)

async function fail(r: Response, what: string): Promise<never> {
  let msg = ''
  try {
    const b: any = await r.json()
    const e = b?.Fault?.Error?.[0]
    msg = e ? [e.Message, e.Detail].filter(Boolean).join(': ') : [b?.error, b?.error_description].filter(Boolean).join(': ')
  } catch { /* no JSON body */ }
  throw new Error(`QuickBooks ${what} failed (HTTP ${r.status})${msg ? ': ' + msg : ''}`)
}

async function token(body: Record<string, string>, f: Fetch, prev?: ErpTokens): Promise<ErpTokens> {
  const r = await f(TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: basic(), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(body).toString(),
  })
  if (!r.ok) await fail(r, 'sign-in')
  const j: any = await r.json()
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token ?? prev?.refreshToken, // refresh tokens rotate: always keep the newest
    expiresAt: Date.now() + Number(j.expires_in ?? 3600) * 1000,
    tenantRef: prev?.tenantRef,
    extra: prev?.extra,
  }
}

async function call(t: ErpTokens, path: string, f: Fetch, init: RequestInit = {}): Promise<any> {
  if (!t.tenantRef) throw new Error('QuickBooks is not connected: no company (realmId) on file')
  const sep = path.includes('?') ? '&' : '?'
  const r = await f(`${apiBase()}/v3/company/${encodeURIComponent(t.tenantRef)}${path}${sep}minorversion=${MINOR}`, {
    ...init,
    headers: { Authorization: `Bearer ${t.accessToken}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  })
  if (!r.ok) await fail(r, 'request')
  return r.json()
}

export const quickbooks: ErpConnector = {
  key: 'quickbooks',
  name: 'QuickBooks Online',
  envKeys: ['QUICKBOOKS_CLIENT_ID', 'QUICKBOOKS_CLIENT_SECRET'],
  scopes: SCOPE,

  authorizeUrl({ state, redirectUri }) {
    const q = new URLSearchParams({ client_id: env('QUICKBOOKS_CLIENT_ID'), response_type: 'code', scope: SCOPE, redirect_uri: redirectUri, state })
    return `${AUTH_URL}?${q}`
  },

  async exchangeCode({ code, redirectUri, query }, f = fetch) {
    const t = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f)
    t.tenantRef = query.realmId
    if (!t.tenantRef) throw new Error('QuickBooks did not return a company id (realmId) on the callback')
    return t
  },

  refresh: (t, f = fetch) => token({ grant_type: 'refresh_token', refresh_token: t.refreshToken ?? '' }, f, t),

  async accounts(t, f = fetch) {
    const out: ErpAccount[] = []
    for (let start = 1; ; start += PAGE) {
      const q = encodeURIComponent(`select * from Account STARTPOSITION ${start} MAXRESULTS ${PAGE}`)
      const j = await call(t, `/query?query=${q}`, f)
      const rows: any[] = j?.QueryResponse?.Account ?? []
      for (const a of rows) out.push({ id: String(a.Id), code: a.AcctNum || undefined, name: a.Name, type: a.AccountType })
      if (rows.length < PAGE) return out
    }
  },

  async pushJournal(t, j: Journal, f = fetch) {
    // balance check in cents before anything is sent
    const dr = j.lines.reduce((s, l) => s + cents(l.debit), 0)
    const cr = j.lines.reduce((s, l) => s + cents(l.credit), 0)
    if (dr !== cr) throw new Error(`Journal does not balance (debit ${dr / 100}, credit ${cr / 100})`)

    const accts = await quickbooks.accounts(t, f)
    const byNum = new Map(accts.filter((a) => a.code).map((a) => [a.code!.trim().toLowerCase(), a]))
    const byName = new Map(accts.map((a) => [a.name.trim().toLowerCase(), a]))
    const missing: string[] = []
    const Line: any[] = []
    for (const l of j.lines) {
      const a = byNum.get(String(l.accountCode).trim().toLowerCase()) ?? byName.get(String(l.accountName).trim().toLowerCase())
      if (!a) { const m = `${l.accountCode} (${l.accountName})`; if (!missing.includes(m)) missing.push(m); continue }
      for (const [side, amt] of [['Debit', l.debit], ['Credit', l.credit]] as const) {
        if (cents(amt) <= 0) continue
        Line.push({
          Description: l.description,
          Amount: cents(amt) / 100,
          DetailType: 'JournalEntryLineDetail',
          JournalEntryLineDetail: { PostingType: side, AccountRef: { value: a.id } },
        })
      }
    }
    if (missing.length) throw new Error(`QuickBooks is missing these accounts (add them or fix the mapping): ${missing.join(', ')}`)

    const body = {
      DocNumber: j.journalRef.slice(0, DOCNUMBER_MAX),
      TxnDate: j.date,
      PrivateNote: `MarichiHR payroll ${j.periodStart} to ${j.periodEnd} (${j.company}); ref ${j.journalRef}`,
      CurrencyRef: { value: j.currency }, // UNVERIFIED: only accepted when multicurrency is on in the QuickBooks company
      Line,
    }
    const res = await call(t, '/journalentry', f, { method: 'POST', body: JSON.stringify(body) })
    const je = res?.JournalEntry
    return { reference: String(je?.DocNumber ?? je?.Id ?? body.DocNumber) }
  },
}

if (require.main === module) {
  process.env.QUICKBOOKS_CLIENT_ID = 'cid'
  process.env.QUICKBOOKS_CLIENT_SECRET = 'sec'
  delete process.env.QUICKBOOKS_ENV
  const ok = (b: unknown, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s }))
  const calls: { url: string; init?: any }[] = []
  const mk = (h: (url: string, init?: any) => Promise<Response>): Fetch => ((u: any, i: any) => { calls.push({ url: String(u), init: i }); return h(String(u), i) }) as any
  ;(async () => {
    const u = new URL(quickbooks.authorizeUrl({ state: 'st', redirectUri: 'https://x/cb' }))
    console.assert(u.origin + u.pathname === AUTH_URL && u.searchParams.get('scope') === SCOPE && u.searchParams.get('state') === 'st' && u.searchParams.get('client_id') === 'cid', 'authorizeUrl')

    const t = await quickbooks.exchangeCode({ code: 'c', redirectUri: 'https://x/cb', query: { realmId: '123' } }, mk(() => ok({ access_token: 'A1', refresh_token: 'R1', expires_in: 3600 })))
    console.assert(t.tenantRef === '123' && t.accessToken === 'A1' && t.refreshToken === 'R1', 'exchangeCode stores realmId')
    console.assert(calls[0].init.headers.Authorization.startsWith('Basic '), 'basic auth')

    const t2 = await quickbooks.refresh(t, mk(() => ok({ access_token: 'A2', refresh_token: 'R2', expires_in: 3600 })))
    console.assert(t2.refreshToken === 'R2' && t2.accessToken === 'A2' && t2.tenantRef === '123', 'refresh rotation')

    const full = Array.from({ length: PAGE }, (_, i) => ({ Id: String(i), Name: `Acct ${i}`, AccountType: 'Expense', AcctNum: i === 0 ? '5000' : undefined }))
    const pageFetch = mk((url) => ok({ QueryResponse: { Account: decodeURIComponent(url).includes(`STARTPOSITION 1 `) ? full : [{ Id: '9001', Name: 'Net Payable', AccountType: 'Liability' }] } }))
    const accts = await quickbooks.accounts(t2, pageFetch)
    console.assert(accts.length === PAGE + 1 && accts[0].code === '5000' && accts[PAGE].name === 'Net Payable', 'accounts paging/mapping')
    console.assert(calls.at(-1)!.url.includes('sandbox-quickbooks') && calls.at(-1)!.url.includes('minorversion=75'), 'sandbox base + minorversion')

    const journal: Journal = {
      journalRef: 'MHR-2026-12-PAYROLL-CYCLE-0001-LONG', date: '2026-12-31', periodStart: '2026-12-01', periodEnd: '2026-12-31', currency: 'ZMW', company: 'Co',
      splitBy: 'none', totals: { debit: 100, credit: 100 }, source: { system: 'MarichiHR', payrollCycleId: 'c', payslips: 1 },
      lines: [
        { accountKey: 'SALARY_EXPENSE', accountCode: '5000', accountName: 'Salaries', description: 'Salaries', debit: 100, credit: 0, dimension: null },
        { accountKey: 'NET_PAYABLE', accountCode: '2100', accountName: 'Net Payable', description: 'Net', debit: 0, credit: 100, dimension: null },
      ],
    }
    let posted: any
    const pf = mk((url, init) => {
      if (url.includes('/query')) return ok({ QueryResponse: { Account: [{ Id: '1', Name: 'x', AcctNum: '5000' }, { Id: '2', Name: 'NET payable' }] } })
      posted = JSON.parse(init.body)
      return ok({ JournalEntry: { Id: '77', DocNumber: posted.DocNumber } })
    })
    const r = await quickbooks.pushJournal(t2, journal, pf)
    const pt = posted.Line.map((l: any) => l.JournalEntryLineDetail.PostingType)
    console.assert(pt[0] === 'Debit' && pt[1] === 'Credit' && posted.Line[0].JournalEntryLineDetail.AccountRef.value === '1' && posted.Line[1].JournalEntryLineDetail.AccountRef.value === '2', 'journal body')
    console.assert(posted.Line.reduce((s: number, l: any) => s + (l.JournalEntryLineDetail.PostingType === 'Debit' ? 1 : -1) * l.Amount, 0) === 0, 'balanced')
    console.assert(posted.DocNumber.length <= DOCNUMBER_MAX && posted.TxnDate === '2026-12-31' && r.reference === posted.DocNumber, 'docnumber/date/reference')

    let err = ''
    await quickbooks.pushJournal(t2, journal, mk((url) => ok({ QueryResponse: { Account: [{ Id: '1', Name: 'x', AcctNum: '5000' }] } }))).catch((e) => { err = e.message })
    console.assert(err.includes('2100') && err.includes('Net Payable'), 'missing-account error')

    let err2 = ''
    await quickbooks.pushJournal(t2, { ...journal, lines: [journal.lines[0]] }, pf).catch((e) => { err2 = e.message })
    console.assert(err2.includes('balance'), 'unbalanced rejected')

    let err3 = ''
    await quickbooks.accounts(t2, mk(() => ok({ Fault: { Error: [{ Message: 'Auth failure', Detail: 'bad token' }] } }, 401))).catch((e) => { err3 = e.message })
    console.assert(err3.includes('401') && err3.includes('Auth failure') && !err3.includes('A2'), 'fault message')
    console.log('quickbooks self-check done')
  })()
}
