// WhatsApp message templates (Meta Cloud API). Business-started messages must use a template Meta has approved, so
// every notification type maps to one of these. Each body has {{1}} = the person's first name and {{2}} = a one-line
// detail (the notification title); the button opens the notification's page in the app.
// Submit them in Meta Business Manager › WhatsApp Manager › Message templates exactly as written here (category
// Utility, language English), then set WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and add "whatsapp" to NOTIFY_CHANNELS.

export interface WaTemplate { name: string; body: string; example: string[]; types: string[] }

export const WA_TEMPLATES: WaTemplate[] = [
  { name: 'marichihr_approval_waiting', body: 'Hello {{1}}, a request is waiting for your approval in MarichiHR: {{2}}. Please review it in the app.', example: ['Mwila', 'Leave request from Ellen Banda, 3 days'],
    types: ['approval.', 'leave.approval.', 'pre_approval.for_finance', 'payroll.signoff', 'tax.override_requested', 'incentive.nominated', 'profile.submitted', 'recruitment.opening_requested', 'privacy.erasure_requested'] },
  { name: 'marichihr_leave_update', body: 'Hello {{1}}, there is an update on your leave in MarichiHR: {{2}}.', example: ['Ellen', 'Your annual leave for 9 to 11 November was approved'],
    types: ['leave.'] },
  { name: 'marichihr_payslip_ready', body: 'Hello {{1}}, {{2}}. You can view and download it in MarichiHR under My payslips.', example: ['Ellen', 'Your payslip for October 2026 is ready'],
    types: ['payslip.released'] },
  { name: 'marichihr_pay_update', body: 'Hello {{1}}, there is an update about pay in MarichiHR: {{2}}.', example: ['Ellen', 'Your tax declaration is verified'],
    types: ['payroll.', 'salary.', 'incentive.', 'tax.', 'fnf.'] },
  { name: 'marichihr_attendance_alert', body: 'Hello {{1}}, please check your attendance in MarichiHR: {{2}}.', example: ['Ellen', 'You were marked absent on 23 October'],
    types: ['attendance.'] },
  { name: 'marichihr_policy_action', body: 'Hello {{1}}, {{2}}. Please read it in MarichiHR and accept it if you are asked to.', example: ['Ellen', 'A new policy was published: Site safety rules'],
    types: ['policy.'] },
  { name: 'marichihr_task_assigned', body: 'Hello {{1}}, you have something to do in MarichiHR: {{2}}.', example: ['Mwila', 'Please complete your profile details'],
    types: ['activity.', 'task.', 'automation:', 'profile.', 'document.', 'leave.mismatch', 'performance.'] },
  { name: 'marichihr_company_news', body: 'Hello {{1}}, there is news from your company on MarichiHR: {{2}}.', example: ['Ellen', 'Q4 townhall on Friday at 10:00'],
    types: ['announcement', 'forum.pinned', 'forum.event', 'kudos.'] },
  // Grievances are confidential: only the case number goes out, never the subject
  { name: 'marichihr_case_update', body: 'Hello {{1}}, there is an update on your case {{2}} in MarichiHR. Please open the app to read it.', example: ['Ellen', 'GRV-0012'],
    types: ['grievance.'] },
  { name: 'marichihr_general_update', body: 'Hello {{1}}, you have a new notification in MarichiHR: {{2}}.', example: ['Ellen', 'Your expense claim was paid'],
    types: [] },
]

// ─── Version 2: a headed message with the exact page address in the text ({{3}}) AND a button. Created again in the sending service under
// new names (ending _v2; Meta does not let a deleted name be reused for 30 days) and switched on with WHATSAPP_TEMPLATES=v2 once approved.
// The button is a fixed address (the right part of the app), so it needs no value at send time; the text carries the exact page.
// Bodies never start or end with a variable (Meta refuses that).
export interface WaTemplateV2 extends WaTemplate { header: string; footer: string; button: { text: string; url: string } }
const APP = 'https://marichi-hr.vercel.app'
const v2 = (name: string, header: string, intro: string, buttonText: string, path: string, example: string[], types: string[], close = 'Thank you.'): WaTemplateV2 => ({
  name: `${name}_v2`, header, footer: 'MarichiHR', body: `Hello {{1}}, ${intro}\n\n{{2}}\n\nOpen it here: {{3}}\n\n${close}`,
  button: { text: buttonText, url: `${APP}${path}` }, example: [...example, `${APP}${path}`], types,
})
export const WA_TEMPLATES_V2: WaTemplateV2[] = [
  v2('marichihr_approval_waiting', 'Approval needed', 'a request is waiting for your decision in MarichiHR.', 'Review request', '/approvals', ['Mwila', 'Leave request from Ellen Banda, 3 days'],
    ['approval.', 'leave.approval.', 'pre_approval.for_finance', 'payroll.signoff', 'tax.override_requested', 'incentive.nominated', 'profile.submitted', 'recruitment.opening_requested']),
  v2('marichihr_payslip_ready', 'Your payslip is ready', 'your payslip is ready in MarichiHR.', 'View payslip', '/payroll', ['Ellen', 'Your payslip for October 2026 is ready'], ['payslip.released'], 'Your payslip is private to you.'),
  v2('marichihr_recruitment_update', 'Hiring update', 'there is news about hiring in MarichiHR.', 'Open recruitment', '/recruitment', ['Mwila', 'An interview was scheduled for the Cashier opening'], ['recruitment.']),
  v2('marichihr_document_reminder', 'Document reminder', 'a document or contract needs your attention in MarichiHR.', 'Open MarichiHR', '/dashboard', ['Ellen', 'Your work permit expires in 30 days'], ['document.', 'contract.']),
  v2('marichihr_exit_task', 'Exit task', 'there is an exit task for you in MarichiHR.', 'Open exits', '/exits', ['Mwila', 'IT clearance for Ellen Banda is waiting'], ['exit.']),
  v2('marichihr_expense_update', 'Expense claim update', 'there is an update on your expense claim in MarichiHR.', 'Open expenses', '/expenses', ['Ellen', 'Your claim for K450 was paid'], ['expense.', 'pre_approval.']),
  v2('marichihr_helpdesk_update', 'HR request update', 'there is an update on your HR request in MarichiHR.', 'Open my request', '/helpdesk', ['Ellen', 'HR replied to your question about leave'], ['helpdesk.']),
  v2('marichihr_leave_update', 'Leave update', 'there is an update on your leave in MarichiHR.', 'Open leave', '/leave', ['Ellen', 'Your annual leave for 9 to 11 November was approved'], ['leave.']),
  v2('marichihr_pay_update', 'Pay update', 'there is an update about pay in MarichiHR.', 'Open payroll', '/payroll', ['Ellen', 'Your tax declaration is verified'], ['payroll.', 'salary.', 'incentive.', 'tax.', 'fnf.']),
  v2('marichihr_attendance_alert', 'Attendance alert', 'please check your attendance in MarichiHR.', 'Open attendance', '/attendance', ['Ellen', 'You were marked absent on 23 October'], ['attendance.']),
  v2('marichihr_policy_action', 'Policy to read', 'there is a company policy for you in MarichiHR.', 'Open policies', '/policies', ['Ellen', 'A new policy was published: Data protection'], ['policy.'], 'Please read it and accept it if you are asked to.'),
  v2('marichihr_task_assigned', 'Something to do', 'you have something to do in MarichiHR.', 'Open my tasks', '/activities', ['Mwila', 'Please complete your profile details'], ['activity.', 'task.', 'automation:', 'profile.', 'leave.mismatch', 'performance.']),
  v2('marichihr_company_news', 'Company news', 'there is news from your company on MarichiHR.', 'Read the news', '/announcements', ['Ellen', 'Q4 townhall on Friday at 10:00'], ['announcement', 'forum.pinned', 'forum.event', 'kudos.']),
  v2('marichihr_case_update', 'Update on your case', 'there is an update on your case in MarichiHR.', 'Open my cases', '/grievances', ['Ellen', 'GRV-0012'], ['grievance.'], 'Only the case number is shown here to protect your privacy.'),
  v2('marichihr_general_update', 'New notification', 'you have a new notification in MarichiHR.', 'Open MarichiHR', '/dashboard', ['Ellen', 'Your expense claim was paid'], []),
]
export const waVersion2 = () => process.env.WHATSAPP_TEMPLATES === 'v2'
export const activeTemplates = (): WaTemplate[] => (waVersion2() ? WA_TEMPLATES_V2 : WA_TEMPLATES)
export const templateFor = (type: string) => { const list = activeTemplates(); return list.find((t) => t.types.some((p) => type.startsWith(p))) ?? list[list.length - 1] }

// The values for a template's {{1}}, {{2}} (and {{3}}, the page address, in version 2)
export function waParams(t: WaTemplate, firstName: string, detail: string, url: string) {
  const all = [firstName, detail, url]
  return all.slice(0, (t.body.match(/\{\{\d+\}\}/g) ?? []).length)
}
// The templates already approved have no link and no button, and editing them is not always possible. So with the current (version 1) templates the page
// address is put at the end of the detail text ({{2}}): WhatsApp turns it into a tappable link, and nothing needs to be approved again. Turn it off with
// WHATSAPP_LINK=off. In version 2 the address has its own value ({{3}}) so it is left out of the detail.
export function detailWithLink(detail: string, url: string, max = 200) {
  if (waVersion2() || process.env.WHATSAPP_LINK === 'off' || !url) return detail
  const room = Math.max(20, max - url.length - 1)
  return `${detail.length > room ? detail.slice(0, room - 1).trimEnd() + '…' : detail} ${url}`
}
export const appLink = (link: string | null | undefined) => { const b = (process.env.APP_URL || process.env.CLIENT_URL || '').replace(/\/$/, ''); const p = (link ?? '/dashboard'); return `${b}${p.startsWith('/') ? '' : '/'}${p}` }

// Meta refuses variables with new lines, tabs or more than four spaces in a row
export const waVar = (s: string, max = 200) => s.replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, max) || '-'

// The detail sent for a notification; grievances send only their case number
export function detailFor(type: string, title: string) {
  if (type.startsWith('grievance.')) return title.match(/[A-Z]{2,}-\d{3,}(-\d+)?/)?.[0] ?? 'your case'
  return title
}

if (require.main === module) {
  console.assert(templateFor('leave.approval.requested').name === 'marichihr_approval_waiting', 'approvals win over leave updates')
  console.assert(templateFor('leave.returned').name === 'marichihr_leave_update')
  console.assert(templateFor('grievance.reply').name === 'marichihr_case_update' && detailFor('grievance.reply', 'New message on GRV-0012') === 'GRV-0012', 'no grievance details')
  console.assert(templateFor('something.new').name === 'marichihr_general_update')
  process.env.WHATSAPP_TEMPLATES = 'v2'
  console.assert(templateFor('recruitment.interview').name === 'marichihr_recruitment_update_v2' && templateFor('recruitment.opening_requested').name === 'marichihr_approval_waiting_v2', 'v2 picks the new template, approvals still win')
  console.assert(templateFor('document.expiring').name === 'marichihr_document_reminder_v2' && templateFor('exit.initiated').name === 'marichihr_exit_task_v2' && templateFor('helpdesk.reply').name === 'marichihr_helpdesk_update_v2', 'v2 document, exit, helpdesk')
  console.assert(WA_TEMPLATES_V2.every((t) => !/^\{\{\d\}\}/.test(t.body) && !/\{\{\d\}\}\.?$/.test(t.body)), 'no body starts or ends with a variable')
  console.assert(waParams(templateFor('leave.approved'), 'A', 'B', 'C').length === 3, 'three values in v2')
  delete process.env.WHATSAPP_TEMPLATES
  console.assert(waParams(templateFor('leave.approved'), 'A', 'B', 'C').length === 2, 'two values in v1')
  console.assert(detailWithLink('Your leave was approved', 'https://x.app/leave') === 'Your leave was approved https://x.app/leave', 'v1 puts the link after the detail')
  console.assert(detailWithLink('a'.repeat(300), 'https://x.app/leave').length <= 200, 'a long detail is shortened to leave room for the link')
  process.env.WHATSAPP_LINK = 'off'; console.assert(detailWithLink('Hi', 'https://x.app/') === 'Hi', 'can be turned off'); delete process.env.WHATSAPP_LINK
  console.assert(waVar('a\nb c     d') === 'a b c   d', 'no new lines, at most three spaces')
  console.log('whatsapp templates ok')
}
