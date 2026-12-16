// A plain on/off switch
export default function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      style={{ width: 46, height: 26, borderRadius: 999, border: 0, padding: 3, cursor: disabled ? 'not-allowed' : 'pointer', background: on ? 'var(--honey)' : 'var(--line)', opacity: disabled ? 0.5 : 1, display: 'flex', justifyContent: on ? 'flex-end' : 'flex-start', transition: 'background .15s' }}>
      <span style={{ width: 20, height: 20, borderRadius: '50%', background: 'var(--card)', boxShadow: '0 1px 3px rgba(0,0,0,.25)' }} />
    </button>
  )
}
