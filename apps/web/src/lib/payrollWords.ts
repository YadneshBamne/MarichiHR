// The words the payroll screens use. Plain language: no internal status names, no abbreviations.
export interface CycleLike { status: string; financeApprovedBy?: string | null; singleApproval?: boolean; paidAt?: string | null; offCycle?: boolean; approvalMode?: string }

export function statusWord(c: CycleLike): string {
  if (c.status === 'disbursed' || c.status === 'locked') return c.paidAt ? 'Paid' : 'Finalised'
  if (c.status === 'approved') return c.singleApproval ? 'Approved' : c.financeApprovedBy ? 'Both approvals given' : 'First approval given'
  if (c.status === 'review') return 'Ready to check'
  if (c.status === 'processing') return 'Calculating'
  return 'Getting ready'
}
export function statusTone(c: CycleLike): string {
  if (c.status === 'disbursed' || c.status === 'locked') return 'ok'
  if (c.status === 'approved') return 'info'
  if (c.status === 'review') return 'honey'
  if (c.status === 'processing') return 'warn'
  return 'mute'
}

// The steps a run goes through, depending on how many people the company has to approve
export function stepsFor(mode: string | undefined): string[] {
  return mode === 'one' ? ['Get ready', 'Calculate', 'Check', 'Approve', 'Finalise'] : ['Get ready', 'Calculate', 'Check', 'First approval', 'Second approval', 'Finalise']
}
// Which step the run is on (0-based)
export function stepIndex(c: CycleLike & { attendanceLockedAt?: string | null }): number {
  const one = c.approvalMode === 'one'
  if (c.status === 'disbursed' || c.status === 'locked') return one ? 4 : 5
  if (c.status === 'approved') return one ? 4 : c.financeApprovedBy ? 5 : 4
  if (c.status === 'review') return 2
  if (c.status === 'processing') return 1
  return c.attendanceLockedAt || c.offCycle ? 1 : 0
}
export const money0 = (v: number, cur: string) => `${cur} ${Number(v ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
