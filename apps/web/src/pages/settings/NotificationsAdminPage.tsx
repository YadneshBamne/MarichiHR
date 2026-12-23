import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import PageHeader from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/Toast'
import { useReveal } from '../../lib/motion'
import Switch from '../../components/ui/Switch'

const errMsg = (e: any) => e?.response?.data?.message || 'Something went wrong'
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

interface Settings { sms: { enabled: boolean }; email: { enabled: boolean; kinds?: Record<string, boolean> }; whatsapp: { enabled: boolean; kinds: Record<string, boolean>; monthlyLimit: number }; push: { enabled: boolean }; quiet: { enabled: boolean; from: string; to: string } }
interface Data { settings: Settings; platform: { email: boolean; emailLive: boolean; whatsapp: boolean; push: boolean; sms: boolean; smsConnected: boolean }; kinds: { key: string; label: string; hint: string; utility: boolean }[]; usedThisMonth: number; timezone: string }

// Settings > Notifications: the company decides which ways of reaching people it uses. Everything always shows in the bell inside MarichiHR.
export default function NotificationsAdminPage() {
  const toast = useToast()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['notify-admin'], queryFn: async () => (await api.get('/notification-settings')).data.data as Data })
  const root = useReveal<HTMLDivElement>(q.isLoading)
  const [s, setS] = useState<Settings | null>(null)
  useEffect(() => { if (q.data) setS(q.data.settings) }, [q.data])
  const dirty = !!(s && q.data && JSON.stringify(s) !== JSON.stringify(q.data.settings))
  const save = useMutation({ mutationFn: async () => (await api.put('/notification-settings', s)).data.data, onSuccess: () => { toast('Saved'); qc.invalidateQueries({ queryKey: ['notify-admin'] }) }, onError: (e) => toast(errMsg(e), 'error') })
  const test = useMutation({ mutationFn: async (channel: 'email' | 'whatsapp' | 'sms') => (await api.post('/notification-settings/test', { channel })).data.data as { ok: boolean; message: string }, onSuccess: (r) => toast(r.message, r.ok ? undefined : 'error'), onError: (e) => toast(errMsg(e), 'error') })
  if (q.isLoading || !s || !q.data) return <div ref={root}><PageHeader title="Notifications" sub="How your company reaches people." /><div className="skeleton" style={{ height: 260, borderRadius: 22 }} /></div>
  const d = q.data
  const up = (patch: Partial<Settings>) => setS({ ...s, ...patch })
  const limit = s.whatsapp.monthlyLimit
  const pct = limit ? Math.min(100, Math.round((d.usedThisMonth / limit) * 100)) : 0

  const Row = ({ title, body, on, onChange, available, note, testChannel }: { title: string; body: string; on: boolean; onChange: (v: boolean) => void; available: boolean; note?: string; testChannel?: 'email' | 'whatsapp' | 'sms' }) => (
    <div style={{ display: 'flex', gap: 14, alignItems: 'center', padding: '14px 0', borderTop: '1px solid var(--line)', flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 220 }}>
        <div style={{ fontWeight: 600 }}>{title} {!available && <span className="pill mute" style={{ marginLeft: 6 }}>Not available yet</span>}</div>
        <div className="dim" style={{ fontSize: 13 }}>{body}</div>
        {note && available && <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>{note}</div>}
      </div>
      {testChannel && <button className="btn btn-ghost btn-sm" disabled={!available || test.isPending} onClick={() => test.mutate(testChannel)}>Send me a test</button>}
      <Switch on={on && available} disabled={!available} onChange={onChange} label={title} />
    </div>
  )

  return (
    <div ref={root}>
      <PageHeader title="Notifications" sub="Every message always appears inside MarichiHR. Choose the extra ways your company reaches people." />
      <div style={{ display: 'grid', gap: 'var(--gap)' }}>
        <section data-card className="card" style={{ padding: '6px 20px 10px' }}>
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', padding: '14px 0' }}>
            <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>Inside MarichiHR</div><div className="dim" style={{ fontSize: 13 }}>The bell at the top of the page. Always on.</div></div>
            <span className="pill ok">Always on</span>
          </div>
          <Row title="Email" body="A short email with a button that opens the right page." on={s.email.enabled} onChange={(v) => up({ email: s.email.kinds ? { ...s.email, enabled: v } : { enabled: v } as any })} available={d.platform.email} testChannel="email"
            note={d.platform.emailLive ? undefined : 'The server is in test mode: emails are not really sent yet.'} />
          {s.email.enabled && d.platform.email && s.email.kinds && (
            <details style={{ margin: '-4px 0 8px 0', padding: '10px 14px', border: '1px solid var(--line)', borderRadius: 14 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 500, fontSize: 14 }}>Choose which emails go out ({d.kinds.filter((k) => s.email.kinds?.[k.key]).length} of {d.kinds.length} on)</summary>
              <p className="dim" style={{ fontSize: 12, margin: '8px 0' }}>Switch on only the emails your company wants to send. Nothing goes out for a kind that is switched off. Password reset and welcome emails are always sent.</p>
              <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => up({ email: { ...s.email, kinds: Object.fromEntries(d.kinds.map((k) => [k.key, true])) } })}>Select all</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => up({ email: { ...s.email, kinds: Object.fromEntries(d.kinds.map((k) => [k.key, false])) } })}>Clear all</button>
              </div>
              <div style={{ display: 'grid', gap: 2 }}>
                {d.kinds.map((k) => (
                  <label key={k.key} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '6px 0', cursor: 'pointer' }}>
                    <input type="checkbox" checked={!!s.email.kinds?.[k.key]} onChange={(e) => up({ email: { ...s.email, kinds: { ...(s.email.kinds ?? {}), [k.key]: e.target.checked } } })} style={{ marginTop: 4 }} />
                    <span><span style={{ fontWeight: 500 }}>{k.label}</span><br /><span className="dim" style={{ fontSize: 12 }}>{k.hint}</span></span>
                  </label>
                ))}
              </div>
            </details>
          )}
          <Row title="WhatsApp" body="A short WhatsApp message. Each person must agree first, in their own notification settings." on={s.whatsapp.enabled} onChange={(v) => up({ whatsapp: { ...s.whatsapp, enabled: v } })} available={d.platform.whatsapp} testChannel="whatsapp" />
          <Row title="Text messages (SMS)" body="A short text message for people without WhatsApp. Each person chooses which kinds they want, because every text costs money." on={s.sms.enabled} onChange={(v) => up({ sms: { enabled: v } })} available={d.platform.sms && d.platform.smsConnected} testChannel="sms"
            note={!d.platform.sms ? 'Not switched on for this server yet.' : !d.platform.smsConnected ? 'Connect an SMS provider first, in Settings › Connections.' : undefined} />
          <Row title="Phone alerts" body="An alert on a phone or computer where the person turned it on, even when MarichiHR is closed." on={s.push.enabled} onChange={(v) => up({ push: { enabled: v } })} available={d.platform.push} />
        </section>

        {s.whatsapp.enabled && d.platform.whatsapp && (
          <section data-card className="card" style={{ padding: 20, display: 'grid', gap: 12 }}>
            <div><h2 style={{ fontSize: 18 }}>What can go on WhatsApp</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>Tick the messages your company wants to send this way. Each message costs money, so the first five are on and the rest are off.</p></div>
            <div style={{ display: 'grid', gap: 2 }}>
              {d.kinds.map((k) => (
                <label key={k.key} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '8px 0', cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!s.whatsapp.kinds[k.key]} onChange={(e) => up({ whatsapp: { ...s.whatsapp, kinds: { ...s.whatsapp.kinds, [k.key]: e.target.checked } } })} style={{ marginTop: 4 }} />
                  <span><span style={{ fontWeight: 500 }}>{k.label}</span>{!k.utility && <span className="pill mute" style={{ marginLeft: 8 }}>Can feel pushy</span>}<br /><span className="dim" style={{ fontSize: 12 }}>{k.hint}</span></span>
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 14, alignItems: 'end', flexWrap: 'wrap' }}>
              <div className="field"><label htmlFor="wa-limit">Most WhatsApp messages a month</label><input id="wa-limit" className="input" type="number" min={0} max={1000000} value={limit} onChange={(e) => up({ whatsapp: { ...s.whatsapp, monthlyLimit: Math.max(0, Math.floor(Number(e.target.value) || 0)) } })} style={{ width: 160 }} /></div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div className="dim" style={{ fontSize: 13 }}>{d.usedThisMonth.toLocaleString()} of {limit.toLocaleString()} used this month</div>
                <div style={{ height: 8, borderRadius: 99, background: 'var(--well)', marginTop: 6, overflow: 'hidden' }}><div style={{ width: `${pct}%`, height: '100%', background: pct >= 80 ? 'var(--warn)' : 'var(--honey)' }} /></div>
              </div>
            </div>
            <p className="dim" style={{ fontSize: 12, margin: 0 }}>At the limit WhatsApp stops until next month. Email and the bell keep working. You get a warning at 80%.</p>
          </section>
        )}

        <section data-card className="card" style={{ padding: 20, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
            <div style={{ flex: 1 }}><h2 style={{ fontSize: 18 }}>Quiet hours</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>WhatsApp and phone alerts wait until the quiet hours end ({d.timezone} time). Email is never held.</p></div>
            <Switch on={s.quiet.enabled} onChange={(v) => up({ quiet: { ...s.quiet, enabled: v } })} label="Quiet hours" />
          </div>
          {s.quiet.enabled && (
            <div style={{ display: 'flex', gap: 12 }}>
              <div className="field"><label htmlFor="q-from">From</label><input id="q-from" className="input" type="time" value={s.quiet.from} onChange={(e) => up({ quiet: { ...s.quiet, from: e.target.value } })} /></div>
              <div className="field"><label htmlFor="q-to">Until</label><input id="q-to" className="input" type="time" value={s.quiet.to} onChange={(e) => up({ quiet: { ...s.quiet, to: e.target.value } })} /></div>
            </div>
          )}
        </section>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save changes'}</button>
          {dirty && <button className="btn btn-ghost" onClick={() => setS(d.settings)}>Undo</button>}
        </div>

        <Numbers />
        <Recent />
      </div>
    </div>
  )
}

// People whose mobile number WhatsApp cannot use
function Numbers() {
  const toast = useToast()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['notify-numbers'], queryFn: async () => (await api.get('/notification-settings/numbers')).data.data as any })
  const [pick, setPick] = useState<string[]>([])
  useEffect(() => { if (q.data) setPick(q.data.people.filter((p: any) => p.fixed).map((p: any) => p.id)) }, [q.data])
  const fix = useMutation({ mutationFn: async () => (await api.post('/notification-settings/numbers/fix', { ids: pick })).data.data, onSuccess: (r) => { toast(`${r.fixed} number${r.fixed === 1 ? '' : 's'} fixed${r.skipped ? `, ${r.skipped} left alone because someone else already has that number` : ''}`); qc.invalidateQueries({ queryKey: ['notify-numbers'] }) }, onError: (e) => toast(errMsg(e), 'error') })
  const n = q.data
  if (!n) return null
  return (
    <section data-card className="card" style={{ padding: 20, display: 'grid', gap: 10 }}>
      <div><h2 style={{ fontSize: 18 }}>Mobile numbers</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>WhatsApp needs a number with its country code, like +260971234567.</p></div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><span className="pill ok">{n.good} ready</span><span className="pill mute">{n.missing} with no number</span><span className={`pill ${n.bad ? 'warn' : 'mute'}`}>{n.bad} to fix</span></div>
      {n.people.length > 0 && (
        <>
          <table className="tbl" style={{ width: '100%' }}>
            <thead><tr><th></th><th>Person</th><th>Number now</th><th>Would become</th></tr></thead>
            <tbody>{n.people.map((p: any) => (
              <tr key={p.id}>
                <td><input type="checkbox" aria-label={`Fix ${p.name}`} disabled={!p.fixed} checked={pick.includes(p.id)} onChange={(e) => setPick(e.target.checked ? [...pick, p.id] : pick.filter((x) => x !== p.id))} /></td>
                <td>{p.name} <span className="dim">· {p.code}</span></td><td>{p.number}</td><td>{p.fixed ?? <span className="dim">Needs to be corrected by hand on their profile</span>}</td>
              </tr>))}</tbody>
          </table>
          <div><button className="btn btn-primary btn-sm" disabled={!pick.length || fix.isPending} onClick={() => fix.mutate()}>Fix {pick.length} selected</button></div>
        </>
      )}
    </section>
  )
}

// What was sent in the last 30 days
function Recent() {
  const [channel, setChannel] = useState('')
  const [status, setStatus] = useState('')
  const q = useQuery({ queryKey: ['notify-log', channel, status], queryFn: async () => (await api.get('/notification-settings/log', { params: { ...(channel && { channel }), ...(status && { status }) } })).data.data as { counts: Record<string, number>; items: any[] }, refetchInterval: 60_000 })
  const WORD: Record<string, [string, string]> = { sent: ['ok', 'Sent'], failed: ['danger', 'Failed'], skipped: ['mute', 'Not sent'], held: ['warn', 'Waiting for morning'] }
  return (
    <section data-card className="card" style={{ padding: 20, display: 'grid', gap: 10 }}>
      <div><h2 style={{ fontSize: 18 }}>Recent messages</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>The last 30 days. "Not sent" shows the reason, such as a missing number or a person who turned it off.</p></div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select className="input" aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)} style={{ width: 150 }}><option value="">All channels</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="push">Phone alerts</option></select>
        <select className="input" aria-label="Result" value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 170 }}><option value="">Any result</option><option value="sent">Sent</option><option value="failed">Failed</option><option value="skipped">Not sent</option><option value="held">Waiting for morning</option></select>
        {Object.entries(q.data?.counts ?? {}).map(([k, v]) => <span key={k} className={`pill ${WORD[k]?.[0] ?? 'mute'}`}>{WORD[k]?.[1] ?? k}: {v}</span>)}
      </div>
      {q.data && !q.data.items.length ? <p className="dim" style={{ fontSize: 13 }}>Nothing yet.</p> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl" style={{ width: '100%', minWidth: 560 }}>
            <thead><tr><th>When</th><th>Person</th><th>Message</th><th>By</th><th>Result</th></tr></thead>
            <tbody>{q.data?.items.map((r, i) => (
              <tr key={i}><td>{when(r.at)}</td><td>{r.person}</td><td>{r.title}</td><td>{r.channel === 'push' ? 'Phone alert' : r.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</td>
                <td><span className={`pill ${WORD[r.status]?.[0] ?? 'mute'}`}>{WORD[r.status]?.[1] ?? r.status}</span>{r.reason && <div className="dim" style={{ fontSize: 12 }}>{r.reason}</div>}</td></tr>))}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}
