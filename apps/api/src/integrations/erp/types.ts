import type { Journal } from '../../modules/accounting/accounting.service'

// A live accounting connector (QuickBooks, Xero, Zoho Books, Sage). The platform registers ONE app with each vendor (client id and secret live in
// the server's environment); each company then authorises that app once ("Connect") and its tokens are stored encrypted per company.
export interface ErpTokens {
  accessToken: string
  refreshToken?: string
  expiresAt?: number // epoch milliseconds
  tenantRef?: string // the company's id inside the ERP: QuickBooks realmId, Xero tenantId, Zoho organization_id, Sage business id
  extra?: Record<string, string> // anything else the vendor needs later (for example Zoho's data-centre domain)
}
export interface ErpAccount { id: string; code?: string; name: string; type?: string }
export type Fetch = typeof fetch
export interface ErpConnector {
  key: 'quickbooks' | 'xero' | 'zoho' | 'sage'
  name: string
  envKeys: string[] // platform app credentials the server needs, for example QUICKBOOKS_CLIENT_ID
  scopes: string
  authorizeUrl(a: { state: string; redirectUri: string }): string
  // callback query values (code, realmId, location, ...) are passed through in `query`
  exchangeCode(a: { code: string; redirectUri: string; query: Record<string, string> }, f?: Fetch): Promise<ErpTokens>
  refresh(t: ErpTokens, f?: Fetch): Promise<ErpTokens>
  accounts(t: ErpTokens, f?: Fetch): Promise<ErpAccount[]>
  // Posts the balanced payroll journal; each line's accountCode is matched to the ERP account (by code/number, then by name). Throws an Error
  // with a plain message naming the missing accounts if any cannot be matched. Returns the ERP's own journal id or number.
  pushJournal(t: ErpTokens, j: Journal, f?: Fetch): Promise<{ reference: string }>
}
