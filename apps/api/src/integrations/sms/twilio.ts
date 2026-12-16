// Twilio SMS. twilio.com/docs/messaging/api/message-resource (Create Message), twilio.com/docs/iam/api/account (Fetch Account).
import type { Fetch, SmsProvider } from './types'

const API = 'https://api.twilio.com/2010-04-01/Accounts'

export function toE164(raw: string): string {
  const digits = String(raw || '').replace(/[\s\-().]/g, '').replace(/^\+/, '')
  if (!/^\d{8,15}$/.test(digits)) throw new Error('The phone number must be 8 to 15 digits in international format')
  return '+' + digits
}

const need = (cfg: Record<string, string>) => {
  const sid = cfg.accountSid?.trim(), token = cfg.authToken?.trim()
  if (!sid || !token) throw new Error('Twilio account SID and auth token are required')
  return { sid, auth: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') }
}

export const twilio: SmsProvider = {
  key: 'twilio',
  name: 'Twilio',
  fields: [
    { key: 'accountSid', label: 'Account SID', required: true, help: 'Starts with AC.' },
    { key: 'authToken', label: 'Auth token', secret: true, required: true },
    { key: 'from', label: 'From number or Messaging Service SID', required: true, help: 'A Twilio number in +E.164 form, or a Messaging Service SID starting with MG.' },
  ],
  async send(cfg, to, text, f: Fetch = fetch) {
    const { sid, auth } = need(cfg)
    const from = cfg.from?.trim()
    if (!from) throw new Error('Twilio needs a From number or Messaging Service SID')
    const body = new URLSearchParams({ To: toE164(to), Body: String(text).trim() })
    if (/^MG[0-9a-f]{32}$/i.test(from)) body.set('MessagingServiceSid', from)
    else body.set('From', from)
    const r = await f(`${API}/${encodeURIComponent(sid)}/Messages.json`, { method: 'POST', headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() })
    const j: any = await r.json().catch(() => ({}))
    // UNVERIFIED: error body shape { code, message, status } (Twilio's standard REST error format).
    if (!r.ok) throw new Error(String(j?.message || `Twilio answered ${r.status}`).slice(0, 200))
    return { id: j.sid }
  },
  async test(cfg, f: Fetch = fetch) {
    try {
      const { sid, auth } = need(cfg)
      const r = await f(`${API}/${encodeURIComponent(sid)}.json`, { headers: { Authorization: auth, Accept: 'application/json' } })
      const j: any = await r.json().catch(() => ({}))
      if (!r.ok) return { ok: false, message: String(j?.message || `Twilio answered ${r.status}`).slice(0, 200) }
      if (j.status && j.status !== 'active') return { ok: false, message: `The Twilio account is ${j.status}` }
      return { ok: true, message: `Connected to ${j.friendly_name || 'your Twilio account'}` }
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
    let bad = false
    try { toE164('abc') } catch { bad = true }
    console.assert(bad, 'rejects junk')
    const cfg = { accountSid: 'AC' + '1'.repeat(32), authToken: 'TOKENSECRET', from: '+15550001111' }
    const ok = await twilio.send(cfg, '0 97 123 4567'.replace('0 ', '+260 '), ' Hi ', mk(201, { sid: 'SM123' }))
    console.assert(ok.id === 'SM123', 'sid')
    console.assert(calls[0].url === `https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`, 'url')
    console.assert(calls[0].init.headers.Authorization === 'Basic ' + Buffer.from(`${cfg.accountSid}:TOKENSECRET`).toString('base64'), 'basic auth')
    const b = new URLSearchParams(calls[0].init.body)
    console.assert(b.get('To') === '+260971234567' && b.get('From') === '+15550001111' && b.get('Body') === 'Hi' && !b.has('MessagingServiceSid'), 'body')
    await twilio.send({ ...cfg, from: 'MG' + 'a'.repeat(32) }, '+260971234567', 'x', mk(201, { sid: 'SM2' }))
    const b2 = new URLSearchParams(calls[1].init.body)
    console.assert(b2.get('MessagingServiceSid') === 'MG' + 'a'.repeat(32) && !b2.has('From'), 'messaging service')
    let msg = ''
    try { await twilio.send(cfg, '+260971234567', 'x', mk(400, { code: 21211, message: "The 'To' number is not valid.", status: 400 })) } catch (e: any) { msg = e.message }
    console.assert(msg === "The 'To' number is not valid." && !msg.includes('TOKENSECRET'), 'failure')
    const t = await twilio.test(cfg, mk(200, { status: 'active', friendly_name: 'Acme' }))
    console.assert(t.ok && t.message.includes('Acme') && calls[3].url.endsWith(`/${cfg.accountSid}.json`), 'test ok')
    console.assert(!(await twilio.test(cfg, mk(401, { message: 'Authenticate' }))).ok, 'test fail')
    console.log('twilio self-check done')
  })()
}
