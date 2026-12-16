// Africa's Talking SMS. developers.africastalking.com (SMS > Sending, Application > Fetch application data).
// UNVERIFIED: the official docs could not be fetched from this machine (HTTP 403 / DNS); endpoints and response shapes below
// come from Africa's Talking help pages and community references. Confirm with a sandbox call before going live.
import type { Fetch, SmsProvider } from './types'

// UNVERIFIED: live and sandbox hosts (api.africastalking.com / api.sandbox.africastalking.com, path /version1).
const base = (username: string) => (username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com') + '/version1'

export function toE164(raw: string): string {
  const digits = String(raw || '').replace(/[\s\-().]/g, '').replace(/^\+/, '')
  if (!/^\d{8,15}$/.test(digits)) throw new Error('The phone number must be 8 to 15 digits in international format')
  return '+' + digits
}

const headers = (apiKey: string) => ({ apiKey, Accept: 'application/json' })
const need = (cfg: Record<string, string>) => {
  if (!cfg.username || !cfg.apiKey) throw new Error("Africa's Talking username and API key are required")
  return { username: cfg.username.trim(), apiKey: cfg.apiKey.trim() }
}

export const africastalking: SmsProvider = {
  key: 'africastalking',
  name: "Africa's Talking",
  fields: [
    { key: 'username', label: 'Username', required: true, help: "Your app username. Use 'sandbox' for testing." },
    { key: 'apiKey', label: 'API key', secret: true, required: true },
    { key: 'senderId', label: 'Sender ID', help: 'Optional. Must be registered and approved with Africa\'s Talking for the country.' },
  ],
  async send(cfg, to, text, f: Fetch = fetch) {
    const { username, apiKey } = need(cfg)
    const body = new URLSearchParams({ username, to: toE164(to), message: String(text).trim() })
    if (cfg.senderId?.trim()) body.set('from', cfg.senderId.trim()) // UNVERIFIED: field name `from` on the legacy endpoint
    const r = await f(`${base(username)}/messaging`, { method: 'POST', headers: { ...headers(apiKey), 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() })
    const raw = await r.text()
    let j: any
    try { j = JSON.parse(raw) } catch { throw new Error(`Africa's Talking answered ${r.status}: ${raw.slice(0, 120).replace(apiKey, '***')}`) }
    const rec = j?.SMSMessageData?.Recipients?.[0]
    if (!r.ok && !rec) throw new Error(`Africa's Talking answered ${r.status}: ${String(j?.SMSMessageData?.Message || j?.message || 'request failed').slice(0, 160)}`)
    if (!rec) throw new Error(String(j?.SMSMessageData?.Message || "Africa's Talking did not accept the message").slice(0, 160))
    // UNVERIFIED: statusCode 101 is "Sent"; the brief also accepts the status text "Success".
    if (rec.statusCode !== 101 && rec.status !== 'Success') throw new Error(String(rec.status || `status code ${rec.statusCode}`))
    return { id: rec.messageId }
  },
  async test(cfg, f: Fetch = fetch) {
    try {
      const { username, apiKey } = need(cfg)
      // UNVERIFIED: GET /version1/user?username=... returns { UserData: { balance } }.
      const r = await f(`${base(username)}/user?username=${encodeURIComponent(username)}`, { headers: headers(apiKey) })
      if (!r.ok) return { ok: false, message: `Africa's Talking refused the username or key (${r.status})` }
      const j: any = await r.json().catch(() => ({}))
      const bal = j?.UserData?.balance
      return { ok: true, message: bal ? `Connected. Balance ${bal}` : 'Connected' }
    } catch (e: any) {
      return { ok: false, message: String(e?.message || e) }
    }
  },
}

if (require.main === module) {
  ;(async () => {
    const calls: any[] = []
    const mk = (status: number, body: any): Fetch => (async (url: any, init: any) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(body), { status }) }) as any
    console.assert(toE164('+260 (97) 123-4567') === '+260971234567', 'normalise')
    console.assert(toE164('0971234567') === '+0971234567', 'digits only')
    let bad = false
    try { toE164('+12') } catch { bad = true }
    console.assert(bad, 'rejects short numbers')
    const cfg = { username: 'sandbox', apiKey: 'SECRETKEY', senderId: 'MARICHI' }
    const ok = await africastalking.send(cfg, '+260 971 234567', ' Hello ', mk(201, { SMSMessageData: { Message: 'Sent to 1/1', Recipients: [{ number: '+260971234567', statusCode: 101, status: 'Success', messageId: 'ATXid_1' }] } }))
    console.assert(ok.id === 'ATXid_1', 'id')
    console.assert(calls[0].url === 'https://api.sandbox.africastalking.com/version1/messaging', 'sandbox url')
    console.assert(calls[0].init.headers.apiKey === 'SECRETKEY', 'apiKey header')
    const b = new URLSearchParams(calls[0].init.body)
    console.assert(b.get('to') === '+260971234567' && b.get('message') === 'Hello' && b.get('from') === 'MARICHI' && b.get('username') === 'sandbox', 'body')
    let msg = ''
    try { await africastalking.send({ ...cfg, username: 'acme' }, '+260971234567', 'x', mk(201, { SMSMessageData: { Recipients: [{ statusCode: 403, status: 'InvalidPhoneNumber' }] } })) } catch (e: any) { msg = e.message }
    console.assert(msg === 'InvalidPhoneNumber' && !msg.includes('SECRETKEY'), 'failure text')
    console.assert(calls[1].url.startsWith('https://api.africastalking.com/version1/messaging'), 'live url')
    const t = await africastalking.test(cfg, mk(200, { UserData: { balance: 'KES 5.0000' } }))
    console.assert(t.ok && t.message.includes('KES 5') && calls[2].url.includes('/user?username=sandbox'), 'test ok')
    console.assert(!(await africastalking.test(cfg, mk(401, {}))).ok, 'test fail')
    console.log('africastalking self-check done')
  })()
}
