import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import api from '../../lib/api'
import PageHeader from '../../components/ui/PageHeader'
import Switch from '../../components/ui/Switch'
import AccountMapping from './AccountMapping'
import { useToast } from '../../components/ui/Toast'
import { useReveal } from '../../lib/motion'

const errMsg = (e: any) => e?.response?.data?.message || 'Something went wrong'
interface Field { key: string; label: string; secret?: boolean; help?: string; required?: boolean }
interface Item { key: string; category: 'accounting' | 'sms'; name: string; blurb: string; mode: 'oauth' | 'fields'; fields?: Field[]; envKeys?: string[]; platformReady: boolean; connected: boolean; enabled: boolean; values: Record<string, string>; lastTestAt: string | null; lastTestOk: boolean | null; lastMessage: string | null; connectedAt: string | null }
const ago = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

// Settings > Connections: the outside services this company uses. Each company signs in to its own accounting system or adds its own SMS keys.
export default function ConnectionsPage() {
  const toast = useToast()
  const qc = useQueryClient()
  const [sp, setSp] = useSearchParams()
  const [mapFor, setMapFor] = useState<null | { key: string; name: string }>(null)
  const q = useQuery({ queryKey: ['connections'], queryFn: async () => (await api.get('/connections')).data.data as { redirectUri: string; items: Item[] } })
  const root = useReveal<HTMLDivElement>(q.isLoading)
  useEffect(() => {
    if (sp.get('connected')) { toast('Connected. Now match your accounts.'); qc.invalidateQueries({ queryKey: ['connections'] }); setMapFor({ key: sp.get('connected')!, name: 'your accounting system' }) }
    if (sp.get('error')) toast(sp.get('error')!, 'error')
    if (sp.get('connected') || sp.get('error')) setSp({}, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => qc.invalidateQueries({ queryKey: ['connections'] })
  const act = useMutation({ mutationFn: async (a: { key: string; path: string; method?: 'post' | 'delete' | 'put'; body?: object }) => (await (api as any)[a.method ?? 'post'](`/connections/${a.key}${a.path}`, a.body)).data.data, onError: (e) => toast(errMsg(e), 'error') })
  const connect = async (key: string) => { try { const r = await act.mutateAsync({ key, path: '/connect' }); window.location.href = r.url } catch { /* shown */ } }
  const test = async (key: string) => { const r = await act.mutateAsync({ key, path: '/test' }); toast(r.message, r.ok ? undefined : 'error'); refresh() }
  const enable = async (key: string, enabled: boolean) => { await act.mutateAsync({ key, path: '/enable', body: { enabled } }); refresh() }
  const remove = async (key: string, name: string) => { if (!window.confirm(`Disconnect ${name}? Its saved keys are deleted.`)) return; await act.mutateAsync({ key, path: '', method: 'delete' }); toast('Disconnected'); refresh() }
  const items = q.data?.items ?? []
  const group = (cat: Item['category'], title: string, sub: string) => (
    <section style={{ display: 'grid', gap: 12 }}>
      <div><h2 style={{ fontSize: 20 }}>{title}</h2><p className="dim" style={{ fontSize: 13, marginTop: 2 }}>{sub}</p></div>
      {items.filter((i) => i.category === cat).map((i) => <Card key={i.key} i={i} onConnect={() => connect(i.key)} onTest={() => test(i.key)} onEnable={(v) => enable(i.key, v)} onRemove={() => remove(i.key, i.name)} onSaved={refresh} onMap={() => setMapFor({ key: i.key, name: i.name })} busy={act.isPending} />)}
    </section>
  )
  return (
    <div ref={root}>
      <PageHeader title="Connections" sub="The outside services your company uses with MarichiHR. Each company connects its own accounts." />
      {mapFor && <AccountMapping erpKey={mapFor.key} erpName={items.find((x) => x.key === mapFor.key)?.name ?? mapFor.name} open onClose={() => setMapFor(null)} />}
      {q.isLoading ? <div className="skeleton" style={{ height: 240, borderRadius: 22 }} /> : (
        <div style={{ display: 'grid', gap: 28 }}>
          {group('accounting', 'Accounting systems', 'After each payroll run is approved, the pay is posted to your accounting system as one journal. Only one can be on at a time. The account codes in Payroll › Accounting export must match your chart of accounts.')}
          {group('sms', 'Text messages (SMS)', 'For people who do not use WhatsApp. SMS is switched on per company in Settings › Notifications once a provider is connected.')}
        </div>
      )}
    </div>
  )
}

function Card({ i, onConnect, onTest, onEnable, onRemove, onSaved, onMap, busy }: { i: Item; onConnect: () => void; onTest: () => void; onEnable: (v: boolean) => void; onRemove: () => void; onSaved: () => void; onMap: () => void; busy: boolean }) {
  const toast = useToast()
  const [vals, setVals] = useState<Record<string, string>>(i.values)
  useEffect(() => setVals(i.values), [i.values])
  const save = async () => { try { await api.put(`/connections/${i.key}/config`, { config: vals }); toast('Saved'); onSaved() } catch (e) { toast(errMsg(e), 'error') } }
  const dirty = JSON.stringify(vals) !== JSON.stringify(i.values)
  return (
    <div className="card" style={{ padding: 18, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontWeight: 600 }}>{i.name} {i.connected ? <span className={`pill ${i.enabled ? 'ok' : 'mute'}`} style={{ marginLeft: 6, textTransform: 'none' }}>{i.enabled ? 'On' : 'Connected, switched off'}</span> : <span className="pill mute" style={{ marginLeft: 6, textTransform: 'none' }}>Not connected</span>}</div>
          <div className="dim" style={{ fontSize: 13 }}>{i.blurb}</div>
        </div>
        {i.connected && <Switch on={i.enabled} onChange={onEnable} label={`Use ${i.name}`} disabled={busy} />}
        {i.mode === 'oauth' && (i.platformReady ? <button className={`btn btn-sm ${i.connected ? 'btn-ghost' : 'btn-primary'}`} disabled={busy} onClick={onConnect}>{i.connected ? 'Sign in again' : `Connect ${i.name}`}</button> : <span className="pill mute" style={{ textTransform: 'none' }}>Coming soon</span>)}
      </div>
      {i.mode === 'fields' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, alignItems: 'end' }}>
          {(i.fields ?? []).map((f) => <div className="field" key={f.key}><label htmlFor={`${i.key}-${f.key}`}>{f.label}{f.required ? '' : ' (optional)'}</label><input id={`${i.key}-${f.key}`} className="input" type={f.secret ? 'password' : 'text'} autoComplete="off" value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />{f.help && <span className="dim" style={{ fontSize: 12 }}>{f.help}</span>}</div>)}
          <div><button className="btn btn-primary btn-sm" disabled={!dirty || busy} onClick={save}>Save keys</button></div>
        </div>
      )}
      {i.connected && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {i.category === 'accounting' && <button className="btn btn-primary btn-sm" disabled={busy} onClick={onMap}>Match your accounts</button>}
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onTest}>Send a test</button>
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onRemove}>Disconnect</button>
          {i.lastTestAt && <span className={`pill ${i.lastTestOk ? 'ok' : 'danger'}`} style={{ textTransform: 'none' }}>{i.lastTestOk ? 'Test passed' : 'Test failed'} · {ago(i.lastTestAt)}</span>}
          {i.lastMessage && <span className="dim" style={{ fontSize: 12 }}>{i.lastMessage}</span>}
        </div>
      )}
    </div>
  )
}
