// Notification categories people can tune. The bell always keeps every notification; email and WhatsApp follow the
// person's choice per category. Mandatory categories (pay, policies to acknowledge) always go out.
export const CATEGORIES = [
  { key: 'approvals', label: 'Approvals and requests', hint: 'Leave, attendance, expenses and pre-approvals waiting for you or decided', prefixes: ['approval.', 'leave.', 'attendance.', 'expense', 'pre_approval.', 'overtime'], mandatory: false },
  { key: 'pay', label: 'Pay', hint: 'Payslips, salary revisions, awards and final settlements', prefixes: ['payslip.', 'salary.', 'payroll.', 'incentive.', 'fnf.', 'tax.'], mandatory: true },
  { key: 'performance', label: 'Goals and reviews', hint: 'Goals to accept, appraisals, probation reviews and acknowledgements', prefixes: ['performance.', 'appraisal.', 'confirmation.'], mandatory: false },
  { key: 'people', label: 'People and records', hint: 'Profile requests, documents, contracts, hiring and exits', prefixes: ['profile.', 'document.', 'contract.', 'recruitment.', 'exit.'], mandatory: false },
  { key: 'policies', label: 'Policies', hint: 'New policies to read and acknowledge', prefixes: ['policy.'], mandatory: true },
  { key: 'workplace', label: 'Workplace', hint: 'Announcements, grievances, helpdesk tickets, timesheets, field tracking, forums and recognition', prefixes: ['announcement', 'grievance.', 'helpdesk.', 'forum.', 'kudos.', 'timesheet.', 'tracking.'], mandatory: false },
  { key: 'other', label: 'Reminders and other alerts', hint: 'Reminders and anything that does not fit the kinds above', prefixes: [], mandatory: false },
] as const

export type CategoryKey = (typeof CATEGORIES)[number]['key']
export type Prefs = Partial<Record<CategoryKey, { email?: boolean; whatsapp?: boolean; push?: boolean; sms?: boolean }>>

export const categoryOf = (type: string): (typeof CATEGORIES)[number] =>
  CATEGORIES.find((c) => c.prefixes.some((p) => type.startsWith(p))) ?? CATEGORIES[CATEGORIES.length - 1]

// Channels default to on: people opt out. Pay and policy stay on for email and phone alerts, but WhatsApp is always the person's own choice.
export function wants(prefs: unknown, type: string, channel: 'email' | 'whatsapp' | 'push' | 'sms') {
  const c = categoryOf(type)
  if (channel === 'sms') return (prefs as Prefs | null)?.[c.key]?.sms === true // text messages cost money: only the kinds the person ticked
  if (c.mandatory && channel !== 'whatsapp') return true
  return (prefs as Prefs | null)?.[c.key]?.[channel] !== false
}
