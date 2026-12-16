import type { ErpConnector } from '../erp/types'
import type { SmsProvider } from '../sms/types'

// What a company can connect. The connectors are loaded on demand so one missing credential never stops the others.
export type Category = 'accounting' | 'sms'
export interface CatalogItem {
  key: string; category: Category; name: string; blurb: string
  mode: 'oauth' | 'fields' // oauth: the company signs in at the vendor; fields: the company types keys
  fields?: { key: string; label: string; secret?: boolean; help?: string; required?: boolean }[]
  envKeys?: string[] // keys the platform needs on the server first (OAuth apps)
  docs?: string
}
const ERP: Record<string, () => ErpConnector> = {
  quickbooks: () => require('../erp/quickbooks').quickbooks, xero: () => require('../erp/xero').xero,
  zoho: () => require('../erp/zoho').zoho, sage: () => require('../erp/sage').sage,
}
const SMS: Record<string, () => SmsProvider> = { africastalking: () => require('../sms/africastalking').africastalking, twilio: () => require('../sms/twilio').twilio }
export const erpOf = (key: string): ErpConnector | null => { try { return ERP[key]?.() ?? null } catch { return null } }
export const smsOf = (key: string): SmsProvider | null => { try { return SMS[key]?.() ?? null } catch { return null } }

export function catalog(): CatalogItem[] {
  const out: CatalogItem[] = []
  const names: Record<string, [string, string]> = {
    quickbooks: ['QuickBooks Online', 'Post each payroll run to QuickBooks as a journal entry.'], xero: ['Xero', 'Post each payroll run to Xero as a manual journal (left as a draft for your accountant).'],
    zoho: ['Zoho Books', 'Post each payroll run to Zoho Books as a journal.'], sage: ['Sage Accounting', 'Post each payroll run to Sage as a journal.'],
  }
  for (const k of Object.keys(ERP)) { const c = erpOf(k); out.push({ key: k, category: 'accounting', name: c?.name ?? names[k][0], blurb: names[k][1], mode: 'oauth', envKeys: c?.envKeys ?? [] }) }
  for (const k of Object.keys(SMS)) { const p = smsOf(k); out.push({ key: k, category: 'sms', name: p?.name ?? k, blurb: 'Send short text messages to people without WhatsApp or a smartphone.', mode: 'fields', fields: p?.fields ?? [] }) }
  return out
}
