// Matching MarichiHR's payroll lines to the accounts in a company's own accounting system. Account types are named differently by each vendor
// (QuickBooks "Expense", Xero "EXPENSE", Zoho "expense", "Other Current Liability", "CURRLIAB"), so the type is checked loosely.
export interface ErpAccount { id: string; code?: string; name: string; type?: string }
export const MAPPED = [
  { key: 'SALARY_EXPENSE', label: 'Salaries and wages', hint: 'The cost of gross pay (an expense account)', kind: 'expense', words: /salar|wage|payroll/ },
  { key: 'EMPLOYER_CONTRIB_EXPENSE', label: 'Employer pension and insurance', hint: 'What the company pays in on top of salary, such as the NAPSA and NHIMA employer share (an expense account)', kind: 'expense', words: /employer|pension|napsa|contribution|statutory/ },
  { key: 'NET_PAYABLE', label: 'Net pay owed to staff', hint: 'Money owed to staff until the bank pays them (a liability account)', kind: 'liab', words: /net|salar|wage|payroll|accrued/ },
  { key: 'TAX_PAYABLE', label: 'PAYE tax owed to the tax office', hint: 'Tax held back from pay and still to be paid to the authority (a liability account)', kind: 'liab', words: /paye|tax|withhold/ },
  { key: 'DEDUCTIONS_PAYABLE', label: 'Staff deductions owed', hint: 'Money held back from pay, such as the NAPSA and NHIMA employee share (a liability account)', kind: 'liab', words: /deduction|napsa|nhima|pension|staff/ },
  { key: 'EMPLOYER_CONTRIB_PAYABLE', label: 'Employer contributions owed', hint: 'The employer share still to be paid to NAPSA, NHIMA and others (a liability account)', kind: 'liab', words: /employer|napsa|pension|contribution/ },
  { key: 'REIMBURSEMENT_EXPENSE', label: 'Staff reimbursements (optional)', hint: 'Expense claims paid back through payroll (an expense account). Leave empty if you do not pay claims through payroll', kind: 'expense', words: /reimburs|claim|staff|expense/, optional: true },
] as const
export type MappedKey = (typeof MAPPED)[number]['key']

const kindOf = (a: ErpAccount) => { const t = (a.type ?? '').toLowerCase(); return /expense|cost/.test(t) ? 'expense' : /liab|payable/.test(t) ? 'liab' : 'other' }
// The first account of the right kind whose name fits best; nothing if no account fits (a wrong guess is worse than an empty box)
export function suggest(key: MappedKey, accounts: ErpAccount[]): ErpAccount | null {
  const m = MAPPED.find((x) => x.key === key)!
  let best: ErpAccount | null = null, bestScore = 0
  for (const a of accounts) {
    if (kindOf(a) !== 'other' && kindOf(a) !== m.kind) continue // never put a liability line on an expense account, or the other way round
    const hits = (a.name.toLowerCase().match(new RegExp(m.words.source, 'g')) ?? []).length // more matching words, better match
    const score = hits * 2 + (kindOf(a) === m.kind ? 1 : 0)
    if (hits && score > bestScore) { best = a; bestScore = score }
  }
  return best
}
// What the company has saved so far, found again in the system's chart (by code, then by name)
export const current = (saved: { code?: string; name?: string } | undefined, accounts: ErpAccount[]) =>
  saved ? accounts.find((a) => (a.code && saved.code && a.code === saved.code) || a.name === saved.code || a.name === saved.name) ?? null : null
// What is stored for the journal: the system's account code when it has one, otherwise its name (the connectors match on either)
export const toSaved = (a: ErpAccount) => ({ code: (a.code || a.name).slice(0, 40), name: a.name.slice(0, 120) })
