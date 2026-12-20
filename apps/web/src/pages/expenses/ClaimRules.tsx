import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '../../lib/api'
import { useToast } from '../../components/ui/Toast'

// Finance: the company's own rule for how old a claim may be.
export default function ClaimRules() {
  const toast = useToast()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['expenses', 'policy'], retry: false, queryFn: async () => (await api.get('/expenses/config/policy')).data.data as { maxAgeDays: number } })
  const [days, setDays] = useState('')
  useEffect(() => { if (q.data) setDays(String(q.data.maxAgeDays)) }, [q.data])
  const save = useMutation({
    mutationFn: async () => (await api.put('/expenses/config/policy', { maxAgeDays: Number(days) })).data.data,
    onSuccess: () => { toast('Saved'); qc.invalidateQueries({ queryKey: ['expenses', 'policy'] }) },
    onError: (e: any) => toast(e?.response?.data?.message || 'Could not save', 'error'),
  })
  if (!q.data) return null
  const n = Number(days)
  return (
    <section className="card" style={{ padding: 18, marginTop: 18, display: 'flex', gap: 14, alignItems: 'end', flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 260 }}>
        <h3 style={{ fontSize: 15, margin: 0 }}>How old a claim can be</h3>
        <p className="dim" style={{ fontSize: 13, margin: '4px 0 0' }}>Staff must claim within this many days of the expense. Late claims are refused with a clear message. Enter 0 for no limit.</p>
      </div>
      <div className="field"><label htmlFor="cr-days">Days</label><input id="cr-days" className="input" type="number" min={0} max={730} value={days} onChange={(e) => setDays(e.target.value)} style={{ width: 110 }} /></div>
      <button className="btn btn-primary" disabled={save.isPending || !Number.isInteger(n) || n < 0 || n > 730 || n === q.data.maxAgeDays} onClick={() => save.mutate()}>Save</button>
    </section>
  )
}
