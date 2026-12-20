import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import QRCode from 'qrcode'
import api, { refreshSession } from '../lib/api'
import { useAuth } from '../contexts/AuthContext'
import { errMsg } from '../lib/hooks/useSalary'
import { inputStyle } from '../components/ui/FormField'
import { card, primaryBtn, ghostBtn, errorBox } from './salary/styles'

// Change your own password (signing you out everywhere else is done by the server)
function ChangePasswordBox() {
  const { changePassword } = useAuth()
  const [f, setF] = useState({ current: '', next: '', confirm: '' })
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const strong = f.next.length >= 10 && /[A-Za-z]/.test(f.next) && /\d/.test(f.next)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => { setDone(false); setF({ ...f, [k]: e.target.value }) }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (f.next !== f.confirm) return setError('The two new passwords do not match')
    setError(''); setBusy(true)
    try { await changePassword(f.current, f.next); setF({ current: '', next: '', confirm: '' }); setDone(true) } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={submit} style={{ ...card, padding: 20, marginBottom: 16, display: 'grid', gap: 10, maxWidth: 440 }}>
      <strong style={{ fontSize: 14, fontWeight: 500 }}>Change password</strong>
      <p style={{ fontSize: 13, color: 'var(--dim)', margin: 0 }}>At least 10 characters, with a letter and a number.</p>
      <input style={inputStyle} type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={f.current} onChange={set('current')} />
      <input style={inputStyle} type="password" autoComplete="new-password" placeholder="New password" aria-label="New password" value={f.next} onChange={set('next')} />
      <input style={inputStyle} type="password" autoComplete="new-password" placeholder="Repeat new password" aria-label="Repeat new password" value={f.confirm} onChange={set('confirm')} />
      <div><button style={primaryBtn} disabled={busy || !f.current || !strong || !f.confirm}>{busy ? 'Saving…' : 'Change password'}</button></div>
      {done && <div style={{ fontSize: 13, color: 'var(--ok)' }}>Password changed.</div>}
      {error && <div style={errorBox}>{error}</div>}
    </form>
  )
}

// Two-factor sign-in with any authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, ...)
export default function SecurityPage() {
  const qc = useQueryClient()
  const { data: me } = useQuery({ queryKey: ['auth-me'], queryFn: async () => (await api.get('/auth/me')).data.data })
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  useEffect(() => {
    setQr(null)
    if (setup) QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 304, color: { dark: '#252523', light: '#ffffff' } }).then(setQr).catch(() => setQr(null))
  }, [setup])
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const { hasRole } = useAuth()
  const company = useQuery({ queryKey: ['company-security'], enabled: hasRole('system_admin'), queryFn: async () => (await api.get('/company')).data.data })
  const setRequire = (v: boolean) => run(async () => { await api.put('/company/security', { requireMfaForAdmins: v }); company.refetch(); setMessage(v ? 'Admins now need two-step sign-in. Anyone without it is taken to this page at their next sign-in.' : 'Two-step sign-in is no longer required for admins.') })

  const run = async (fn: () => Promise<void>) => {
    setError('')
    setMessage('')
    setBusy(true)
    try { await fn() } catch (err) { setError(errMsg(err)) } finally { setBusy(false) }
  }
  const start = () => run(async () => { setSetup((await api.post('/auth/mfa/setup')).data.data); setCode('') })
  const enable = () => run(async () => {
    const r = (await api.post('/auth/mfa/enable', { code })).data.data
    setCodes(r.recoveryCodes ?? null)
    // a token issued before this step still says "set up two-step": get a fresh one
    try { await refreshSession() } catch { /* the next page load refreshes it */ }
    setSetup(null)
    setCode('')
    setMessage('Two-factor authentication is on. You will be asked for a code each time you sign in.')
    qc.invalidateQueries({ queryKey: ['auth-me'] })
  })
  const newCodes = () => run(async () => { setCodes((await api.post('/auth/mfa/recovery-codes', { code })).data.data.recoveryCodes); setCode('') })
  const disable = () => run(async () => {
    await api.post('/auth/mfa/disable', { code })
    setCode('')
    setMessage('Two-factor authentication is off.')
    qc.invalidateQueries({ queryKey: ['auth-me'] })
  })

  const codeInput = (
    <input
      style={{ ...inputStyle, width: 140, letterSpacing: '0.3em', fontVariantNumeric: 'tabular-nums' }}
      inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456" aria-label="6-digit code"
      value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
    />
  )

  return (
    <div>
      <h2 style={{ fontSize: 'clamp(32px, 4vw, 46px)', fontFamily: 'var(--font-display)', fontWeight: 400, letterSpacing: '-0.02em', margin: 0 }}>Security</h2>
      <p style={{ fontSize: 13, color: 'var(--faint)', marginTop: 2, marginBottom: 20 }}>Change your password and protect your account with a second step at sign-in.</p>
      <ChangePasswordBox />
      <div style={{ ...card, padding: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <strong style={{ fontSize: 14, fontWeight: 500 }}>Two-factor authentication</strong>
          <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 'var(--r-card)', backgroundColor: me?.mfaEnabled ? 'var(--ok-bg)' : 'var(--well)', color: me?.mfaEnabled ? 'var(--ok)' : 'var(--dim)' }}>
            {me?.mfaEnabled ? 'On' : 'Off'}
          </span>
        </div>
        <p style={{ fontSize: 13, color: 'var(--dim)', margin: '0 0 16px' }}>Use an authenticator app to generate a 6-digit code that changes every 30 seconds.</p>

        {me?.mfaEnabled ? (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            {codeInput}
            <button style={ghostBtn} disabled={code.length !== 6 || busy} onClick={disable}>Turn off</button>
            <button style={ghostBtn} disabled={code.length !== 6 || busy} onClick={newCodes}>Get new recovery codes</button>
          </div>
        ) : !setup ? (
          <button style={primaryBtn} disabled={busy} onClick={start}>Set up two-factor authentication</button>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              {/* QR of the otpauth:// link, drawn in the browser (the secret never leaves this page) */}
              {qr && <img src={qr} alt="QR code to add MarichiHR to your authenticator app" width={168} height={168} style={{ borderRadius: 14, background: '#fff', padding: 8, border: '1px solid var(--line)', flexShrink: 0 }} />}
              <ol style={{ fontSize: 13, color: 'var(--ink)', margin: 0, paddingLeft: 18, lineHeight: 1.7, flex: '1 1 220px', minWidth: 0 }}>
                <li>Open your authenticator app (Google Authenticator, Microsoft Authenticator…) and scan this QR code.</li>
                <li>Can't scan? Choose "Enter a setup key" and type: <code style={{ fontSize: 13, backgroundColor: 'var(--well)', padding: '2px 6px', borderRadius: 4, wordBreak: 'break-all' }}>{setup.secret.match(/.{1,4}/g)!.join(' ')}</code> (time-based)</li>
                <li>Type the 6-digit code the app shows.</li>
              </ol>
            </div>
            <a href={setup.otpauthUrl} style={{ fontSize: 12, color: 'var(--brand)' }}>On this phone? Open in authenticator app</a>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              {codeInput}
              <button style={primaryBtn} disabled={code.length !== 6 || busy} onClick={enable}>Verify and turn on</button>
              <button style={ghostBtn} onClick={() => setSetup(null)}>Cancel</button>
            </div>
          </div>
        )}
        {codes && <div style={{ marginTop: 16, padding: 14, borderRadius: 14, background: 'var(--well)' }}>
          <strong style={{ fontSize: 14, fontWeight: 500 }}>Save these recovery codes now</strong>
          <p style={{ fontSize: 13, color: 'var(--dim)', margin: '4px 0 10px' }}>If you lose your phone, each code lets you sign in once. They are shown only this one time. Keep them somewhere safe, not on the same phone.</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 6, fontFamily: 'monospace', fontSize: 14 }}>{codes.map((c) => <span key={c}>{c}</span>)}</div>
          <div style={{ display: 'flex', gap: 10, marginTop: 12 }}><button style={ghostBtn} onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>Copy</button><button style={primaryBtn} onClick={() => setCodes(null)}>I have saved them</button></div>
        </div>}
        {message && <div style={{ marginTop: 12, fontSize: 13, color: 'var(--ok)' }}>{message}</div>}
        {error && <div style={errorBox}>{error}</div>}
      </div>
      {hasRole('system_admin') && company.data && (
        <div style={{ ...card, padding: 20, marginTop: 16 }}>
          <strong style={{ fontSize: 14, fontWeight: 500 }}>Two-step sign-in for admins</strong>
          <p style={{ fontSize: 13, color: 'var(--dim)', margin: '6px 0 14px' }}>When this is on, every System admin, HR admin, Payroll admin and Compliance officer must set up two-step sign-in. Until they do, the only page they can open is this one.</p>
          <button style={company.data.mfaRequiredForAdmins ? ghostBtn : primaryBtn} disabled={busy || (!company.data.mfaRequiredForAdmins && !me?.mfaEnabled)} onClick={() => setRequire(!company.data.mfaRequiredForAdmins)}>{company.data.mfaRequiredForAdmins ? 'Stop requiring it' : 'Require it for admins'}</button>
          {!company.data.mfaRequiredForAdmins && !me?.mfaEnabled && <span style={{ fontSize: 12, color: 'var(--faint)', marginLeft: 10 }}>Turn it on for your own account first.</span>}
        </div>
      )}
    </div>
  )
}
