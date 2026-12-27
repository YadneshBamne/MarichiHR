import mongoose from 'mongoose'
import { WA_TEMPLATES_V2, templateFor } from './whatsapp-templates'
import { wants } from './preferences'

// What each company has chosen for email, WhatsApp and phone alerts (MongoDB API only; on the Postgres API there are no company choices and
// the old behaviour stays). The server decides which channels EXIST (NOTIFY_CHANNELS and the keys); the company decides which of them it USES;
// the person decides for themselves. A message goes out on a channel only when all three agree.

// The 10 WhatsApp templates in plain words. "utility" kinds are on by default; Meta treats the others as Marketing.
export const WA_KINDS: { key: string; label: string; hint: string; utility: boolean }[] = [
  { key: 'marichihr_approval_waiting', label: 'Something is waiting for approval', hint: 'Leave, expenses and other requests that need a decision', utility: true },
  { key: 'marichihr_leave_update', label: 'Leave decisions', hint: 'Your leave was approved, declined or changed', utility: true },
  { key: 'marichihr_payslip_ready', label: 'Payslip is ready', hint: 'Tells the person their payslip can be opened', utility: true },
  { key: 'marichihr_attendance_alert', label: 'Attendance alerts', hint: 'Marked absent, clock-in problems', utility: true },
  { key: 'marichihr_case_update', label: 'Grievance case updates', hint: 'Only the case number is sent, never the subject', utility: true },
  { key: 'marichihr_pay_update', label: 'Other pay updates', hint: 'Salary changes, tax declarations, awards', utility: false },
  { key: 'marichihr_policy_action', label: 'Policies to read', hint: 'A new policy to read and accept', utility: false },
  { key: 'marichihr_task_assigned', label: 'Tasks and reminders', hint: 'Something to do, profile and document reminders', utility: false },
  { key: 'marichihr_company_news', label: 'Company news', hint: 'Announcements and community posts', utility: false },
  { key: 'marichihr_recruitment_update', label: 'Hiring news', hint: 'Interviews, applications and openings', utility: false },
  { key: 'marichihr_document_reminder', label: 'Documents and contracts', hint: 'A document or contract is about to expire', utility: true },
  { key: 'marichihr_exit_task', label: 'Exit tasks', hint: 'Clearances and settlement steps for someone leaving', utility: false },
  { key: 'marichihr_expense_update', label: 'Expense claims', hint: 'A claim was approved, refused or paid', utility: true },
  { key: 'marichihr_helpdesk_update', label: 'HR requests', hint: 'Replies and status changes on a helpdesk request', utility: true },
  { key: 'marichihr_general_update', label: 'Everything else', hint: 'Any other notification', utility: false },
]

export interface NotifySettings {
  email: { enabled: boolean; kinds: Record<string, boolean> } // the main switch, then one switch for each kind of email (same kinds as WhatsApp)
  whatsapp: { enabled: boolean; kinds: Record<string, boolean>; monthlyLimit: number }
  push: { enabled: boolean }
  sms: { enabled: boolean } // text messages through the company's own SMS provider (Settings > Connections); off until switched on
  quiet: { enabled: boolean; from: string; to: string } // no WhatsApp or phone alerts in these hours: held until they end
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
export function normalize(raw: any): NotifySettings {
  const r = raw && typeof raw === 'object' ? raw : {}
  const limit = Number(r.whatsapp?.monthlyLimit)
  return {
    email: { enabled: bool(r.email?.enabled, true), kinds: Object.fromEntries(WA_KINDS.map((k) => [k.key, bool(r.email?.kinds?.[k.key], true)])) },
    whatsapp: {
      enabled: bool(r.whatsapp?.enabled, false),
      kinds: Object.fromEntries(WA_KINDS.map((k) => [k.key, bool(r.whatsapp?.kinds?.[k.key], k.utility)])),
      monthlyLimit: Number.isInteger(limit) && limit >= 0 && limit <= 1_000_000 ? limit : 2000,
    },
    push: { enabled: bool(r.push?.enabled, true) },
    sms: { enabled: bool(r.sms?.enabled, false) },
    quiet: { enabled: bool(r.quiet?.enabled, true), from: HHMM.test(r.quiet?.from) ? r.quiet.from : '21:00', to: HHMM.test(r.quiet?.to) ? r.quiet.to : '07:00' },
  }
}

// ─── Quiet hours ───
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
function localMinutes(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]))
  return Number(p.hour) * 60 + Number(p.minute)
}
export function inQuiet(now: Date, tz: string, q: NotifySettings['quiet']) {
  if (!q.enabled || q.from === q.to) return false
  const m = localMinutes(now, tz), a = minutesOf(q.from), b = minutesOf(q.to)
  return a < b ? m >= a && m < b : m >= a || m < b // a window that crosses midnight (21:00 to 07:00)
}
export function nextOpen(now: Date, tz: string, q: NotifySettings['quiet']) {
  let t = new Date(Math.ceil(now.getTime() / 60000) * 60000)
  for (let i = 0; i < 24 * 60 && inQuiet(t, tz, q); i++) t = new Date(t.getTime() + 60000)
  return t
}

// ─── The decision for one person and one channel ───
export type Channel = 'email' | 'whatsapp' | 'push' | 'sms'
export type Decision = { send: true } | { send: false; reason: string; holdUntil?: Date }
export function decide(o: { channel: Channel; s: NotifySettings | null; type: string; prefs: any; consent: boolean; hasNumber: boolean; now: Date; tz: string; smsReady?: boolean }): Decision {
  const { channel, s, type, prefs } = o
  const personOff = (): Decision | null => (wants(prefs, type, channel) ? null : { send: false, reason: 'The person turned this off' })
  if (channel === 'whatsapp') {
    if (s && !s.whatsapp.enabled) return { send: false, reason: 'WhatsApp is switched off for the company' }
    if (!o.consent) return { send: false, reason: 'The person has not agreed to WhatsApp messages' }
    if (s && !s.whatsapp.kinds[templateFor(type).name.replace(/_v2$/, '')]) return { send: false, reason: 'The company does not send this kind of message on WhatsApp' }
    const off = personOff(); if (off) return off
    if (!o.hasNumber) return { send: false, reason: 'No valid mobile number' }
  } else if (channel === 'sms') {
    // SMS costs money for every message: the company switches it on, has a provider connected, and the person ticks the kinds they want
    if (!s?.sms.enabled) return { send: false, reason: 'Text messages are switched off for the company' }
    if (!o.smsReady) return { send: false, reason: 'No SMS provider is connected' }
    const off = personOff(); if (off) return off
    if (!o.hasNumber) return { send: false, reason: 'No valid mobile number' }
  } else {
    if (s && !s[channel].enabled) return { send: false, reason: `${channel === 'email' ? 'Email' : 'Phone alerts'} switched off for the company` }
    if (s && channel === 'email' && !s.email.kinds[templateFor(type).name.replace(/_v2$/, '')]) return { send: false, reason: 'The company does not send this kind of email' }
    const off = personOff(); if (off) return off
  }
  if (s && channel !== 'email' && inQuiet(o.now, o.tz, s.quiet)) return { send: false, reason: 'Quiet hours: held until morning', holdUntil: nextOpen(o.now, o.tz, s.quiet) }
  return { send: true }
}

// ─── Storage (MongoDB only) ───
const mongoOn = () => process.env.DB_PROVIDER === 'mongo'
const tenants = () => mongoose.connection.collection('tenants')
const cache = new Map<string, { at: number; v: { s: NotifySettings; tz: string; country: string | null } }>()
export async function getSettings(tenantId: string): Promise<{ s: NotifySettings; tz: string; country: string | null } | null> {
  if (!mongoOn()) return null
  const hit = cache.get(tenantId)
  if (hit && Date.now() - hit.at < 15000) return hit.v
  const t: any = await tenants().findOne({ _id: tenantId } as any, { projection: { notifySettings: 1, timezone: 1, primaryCountry: 1, countryCodes: 1, sandbox: 1 } })
  const s0 = normalize(t?.notifySettings)
  if (t?.sandbox) { s0.email.enabled = false; s0.whatsapp.enabled = false; s0.sms.enabled = false; s0.push.enabled = false } // the test company never contacts anyone outside
  const v = { s: s0, tz: t?.timezone || 'UTC', country: t?.primaryCountry || t?.countryCodes?.[0] || null }
  cache.set(tenantId, { at: Date.now(), v })
  return v
}
export async function saveSettings(tenantId: string, s: NotifySettings) {
  await tenants().updateOne({ _id: tenantId } as any, { $set: { notifySettings: s } })
  cache.delete(tenantId)
}

// Count one WhatsApp message against this month's limit. Returns false when the limit is reached (the message is not sent).
const monthOf = (d = new Date()) => d.toISOString().slice(0, 7)
export async function reserveWhatsApp(tenantId: string, limit: number): Promise<{ ok: boolean; used: number }> {
  if (!mongoOn()) return { ok: true, used: 0 }
  const m = monthOf()
  await tenants().updateOne({ _id: tenantId, 'notifyUsage.month': { $ne: m } } as any, { $set: { notifyUsage: { month: m, whatsapp: 0, warned: false } } })
  const r: any = await tenants().findOneAndUpdate({ _id: tenantId, 'notifyUsage.whatsapp': { $lt: limit } } as any, { $inc: { 'notifyUsage.whatsapp': 1 } }, { returnDocument: 'after' })
  const doc = r?.value ?? r
  if (!doc || !doc.notifyUsage) return { ok: false, used: limit }
  return { ok: true, used: doc.notifyUsage.whatsapp }
}
export async function usageOf(tenantId: string) {
  const t: any = await tenants().findOne({ _id: tenantId } as any, { projection: { notifyUsage: 1 } })
  return t?.notifyUsage?.month === monthOf() ? Number(t.notifyUsage.whatsapp) || 0 : 0
}
// True once per month, when use first reaches 80% of the limit (the caller then tells the admins)
export async function warnedAt80(tenantId: string, used: number, limit: number) {
  if (!limit || used < Math.ceil(limit * 0.8)) return false
  const r = await tenants().updateOne({ _id: tenantId, 'notifyUsage.warned': { $ne: true } } as any, { $set: { 'notifyUsage.warned': true } })
  return r.modifiedCount > 0
}
export async function adminUserIds(tenantId: string): Promise<string[]> {
  const rows: any[] = await mongoose.connection.collection('users').find({ tenantId, active: true, userRoles: { $elemMatch: { roleName: { $in: ['hr_admin', 'system_admin'] } } } } as any, { projection: { _id: 1 } }).toArray()
  return rows.map((u) => String(u._id))
}

// Platform side: which channels this server offers at all
export function platformChannels() {
  const on = (process.env.NOTIFY_CHANNELS || 'email').split(',').map((c) => c.trim())
  const waKey = process.env.WHATSAPP_PROVIDER === 'marichitalks' ? !!process.env.MARICHITALKS_API_KEY : !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID)
  return {
    sms: on.includes('sms'),
    email: on.includes('email'), emailLive: !!process.env.EMAIL_TRANSPORT && process.env.EMAIL_TRANSPORT !== 'log',
    whatsapp: on.includes('whatsapp') && waKey,
    push: !!(process.env.PUSH_ENABLED === 'true' && process.env.VAPID_PUBLIC_KEY),
  }
}

// ─── Mobile numbers: is it a number WhatsApp can use, and how to repair the common mistake ───
export const CALLING_CODE: Record<string, string> = { ZM: '260', IN: '91', KE: '254', NG: '234', ZW: '263', TZ: '255', UG: '256', MW: '265', ZA: '27', GB: '44', US: '1', GH: '233', BW: '267', MZ: '258', NA: '264', RW: '250' }
export const validNumber = (n?: string | null) => !!n && /^\+[1-9]\d{7,14}$/.test(n.replace(/[\s-]/g, ''))
// A number written without its country code (0971234567) or with the code but no plus (260971234567); null when it cannot be repaired safely
export function repairNumber(n: string | null | undefined, country: string | null): string | null {
  const code = CALLING_CODE[String(country ?? '').toUpperCase()]
  const d = String(n ?? '').replace(/[\s()-]/g, '')
  if (!code || !d || validNumber(d) || !/^\d+$/.test(d)) return null
  const out = d.startsWith('0') && !d.startsWith('00') ? `+${code}${d.slice(1)}` : d.startsWith(code) ? `+${d}` : d.startsWith('00') ? `+${d.slice(2)}` : null
  return out && validNumber(out) ? out : null
}

if (require.main === module) {
  const s = normalize({})
  console.assert(!s.whatsapp.enabled && s.email.enabled && s.whatsapp.kinds.marichihr_leave_update && !s.whatsapp.kinds.marichihr_company_news && s.whatsapp.monthlyLimit === 2000, 'defaults')
  const night = new Date('2026-12-16T21:30:00Z') // 23:30 in Lusaka (UTC+2)
  console.assert(inQuiet(night, 'Africa/Lusaka', s.quiet) && !inQuiet(new Date('2026-12-16T10:00:00Z'), 'Africa/Lusaka', s.quiet), 'quiet window crossing midnight')
  console.assert(nextOpen(night, 'Africa/Lusaka', s.quiet).toISOString() === '2026-12-17T05:00:00.000Z', 'held until 07:00 local')
  const on = normalize({ whatsapp: { enabled: true } })
  const base = { s: on, type: 'leave.approved', prefs: {}, consent: true, hasNumber: true, now: new Date('2026-12-16T10:00:00Z'), tz: 'Africa/Lusaka' }
  console.assert(decide({ ...base, channel: 'whatsapp' }).send, 'all agree')
  console.assert(!decide({ ...base, channel: 'whatsapp', consent: false }).send, 'no consent')
  console.assert(!decide({ ...base, channel: 'whatsapp', s: normalize({}) }).send, 'company off')
  console.assert(!decide({ ...base, channel: 'whatsapp', type: 'announcement.new' }).send, 'marketing kind off by default')
  console.assert(!decide({ ...base, channel: 'whatsapp', prefs: { approvals: { whatsapp: false } } }).send, 'person off')
  console.assert(decide({ ...base, channel: 'whatsapp', type: 'payslip.released', prefs: { pay: { whatsapp: false } } }).send === false, 'person can turn pay WhatsApp off')
  console.assert(decide({ ...base, channel: 'email', type: 'payslip.released', prefs: { pay: { email: false } } }).send, 'pay email stays on')
  const held: any = decide({ ...base, channel: 'whatsapp', now: night }); console.assert(!held.send && held.holdUntil, 'held at night')
  console.assert(decide({ ...base, channel: 'email', now: night }).send, 'email is not held at night')
  console.assert(!decide({ ...base, channel: 'email', s: normalize({ email: { enabled: true, kinds: { marichihr_leave_update: false } } }) }).send, 'a kind switched off sends no email')
  console.assert(decide({ ...base, channel: 'email', s: normalize({ email: { enabled: true, kinds: { marichihr_company_news: false } } }) }).send, 'other kinds still go')
  console.assert(repairNumber('0971234567', 'ZM') === '+260971234567' && repairNumber('260971234567', 'ZM') === '+260971234567' && repairNumber('+260971234567', 'ZM') === null && repairNumber('abc', 'ZM') === null && repairNumber('0971234567', null) === null, 'repair')
  console.assert(validNumber('+260 97-123 4567') && !validNumber('0971234567'), 'valid')
  console.log('notify settings self-check done', WA_TEMPLATES_V2.length === WA_KINDS.length ? '' : 'KINDS MISMATCH')
}
