import mongoose from 'mongoose'
import { transportsFor } from './notify'
import { pushTo } from './push'
import { decide, getSettings, reserveWhatsApp, validNumber } from './notify.settings'

// Messages held for quiet hours (MongoDB API): once the hours end they are sent, unless the company or the person has since switched
// the channel off, or the message is more than a day old (then it is dropped, since it would only confuse). Idempotent: a message is
// sent once, because its record changes from "held" to "sent" in the same step.
const col = (n: string) => mongoose.connection.collection(n)
const DAY = 24 * 3600 * 1000

export async function sendHeld(tenantId?: string) {
  const now = new Date()
  const rows: any[] = await col('notifications').find({ ...(tenantId && { tenantId }), deliveries: { $elemMatch: { status: 'held', sendAt: { $lte: now.toISOString() } } } } as any).limit(500).toArray()
  let sent = 0, dropped = 0
  const users = new Map<string, any>(), phones = new Map<string, string | null>()
  for (const n of rows) {
    if (!users.has(n.userId)) {
      users.set(n.userId, await col('users').findOne({ _id: n.userId } as any))
      const e: any = await col('employees').findOne({ userId: n.userId } as any)
      phones.set(n.userId, e?.mobileWork || e?.mobilePersonal || null)
    }
    const u = users.get(n.userId), phone = phones.get(n.userId), cfg = await getSettings(n.tenantId), transports = transportsFor()
    const out: any[] = []
    for (const d of n.deliveries as any[]) {
      if (d.status !== 'held' || d.sendAt > now.toISOString()) { out.push(d); continue }
      const drop = (reason: string) => { dropped++; out.push({ channel: d.channel, transport: d.transport, status: 'skipped', reason }) }
      if (!u || !u.active) { drop('The person no longer has an account'); continue }
      if (now.getTime() - new Date(n.createdAt).getTime() > DAY) { drop('Too late to send'); continue }
      const ch = d.channel as 'whatsapp' | 'push' | 'sms'
      const dec = decide({ channel: ch, smsReady: ch === 'sms' ? !!(await require('../../integrations/connections/store.mongo').activeSms(n.tenantId)) : undefined, s: cfg?.s ?? null, type: n.type, prefs: u.notifyPrefs, consent: !!u.notifyPrefs?.whatsappConsent, hasNumber: validNumber(phone), now, tz: cfg?.tz ?? 'UTC' })
      if (!dec.send) { if (dec.holdUntil) out.push({ ...d, sendAt: dec.holdUntil.toISOString() }); else drop(dec.reason); continue }
      try {
        if (ch === 'whatsapp') {
          if (!transports.whatsapp) { drop('WhatsApp is not available on this server'); continue }
          if (cfg && !(await reserveWhatsApp(n.tenantId, cfg.s.whatsapp.monthlyLimit)).ok) { drop('The monthly WhatsApp limit is reached'); continue }
          await transports.whatsapp.send({ to: { name: u.fullName, email: u.email, phone }, subject: n.title, text: n.body, type: n.type, link: n.link ?? null })
        } else if (ch === 'sms') {
          if (!transports.sms) throw new Error('SMS is not available on this server')
          await transports.sms.send({ to: { name: u.fullName, email: u.email, phone }, subject: n.title, text: n.body, type: n.type, link: n.link ?? null, tenantId: n.tenantId })
        } else await pushTo(n.userId, { title: n.title, body: n.body, link: n.link })
        sent++; out.push({ channel: d.channel, transport: d.transport, status: 'sent', at: now.toISOString(), note: 'sent after quiet hours' })
      } catch (e: any) { out.push({ channel: d.channel, transport: d.transport, status: 'failed', error: String(e?.message || e).slice(0, 200) }) }
    }
    await col('notifications').updateOne({ _id: n._id, deliveries: n.deliveries } as any, { $set: { deliveries: out } })
  }
  return { sent, dropped }
}
