import type { StatutoryBuilder, StatutoryFile, StatutoryInput, StatutoryRow } from './types'

// Shared helpers for every builder in this folder (kept here so the folder needs no extra file).
export const money = (n: number) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2)
export const csvCell = (v: string | number) => {
  const s = String(v ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
export const csv = (rows: (string | number)[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
export const dmy = (iso?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '')
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}
export const ym = (i: StatutoryInput) => `${i.period.year}-${String(i.period.month).padStart(2, '0')}`
export const count = (rows: StatutoryRow[], bad: (r: StatutoryRow) => boolean) => rows.filter(bad).length
export const missing = (n: number, what: string) => (n ? `${n} ${n === 1 ? 'person has' : 'people have'} no ${what}` : '')
export const clean = (a: string[]) => a.filter(Boolean)
export const blank = (v?: string | null) => !v || !String(v).trim()

const COLS = ['Account Number', 'Year', 'Month', 'SSN', 'NRC', 'Surname', 'First Name', 'Other Names', 'Date of Birth', 'Gross Pay', 'Employee Share', 'Employer Share']

export const napsaZm: StatutoryBuilder = {
  key: 'napsa_zm',
  authority: 'NAPSA',
  label: 'NAPSA monthly contribution return (iCARE CSV)',
  country: 'ZM',
  verified: false,
  source: 'https://smartlinkerp.com/napsa/returns-submission-guide (third party); NAPSA guide: https://napsa.co.zm/download/publication/iCARE_RETURNS_PAYMENTS_USER_GUIDE_2025_V2',
  build(i) {
    const body = csv([
      COLS,
      ...i.rows.map((r) => [
        i.employer.napsaNumber || '', i.period.year, i.period.month, r.ssn || '', r.nrc || '',
        r.lastName, r.firstName, r.otherNames || '', dmy(r.dob), money(r.gross), money(r.napsaEmployee), money(r.napsaEmployer),
      ]),
    ])
    const f: StatutoryFile = {
      filename: `NAPSA_${ym(i)}.csv`, contentType: 'text/csv; charset=utf-8', body,
      notes: ['This layout comes from a third-party guide, not from NAPSA. Check the column names, order and month format against NAPSA\'s current iCARE template before the first real upload.'],
    }
    return f
  },
  validate(i) {
    return clean([
      blank(i.employer.napsaNumber) ? 'the employer NAPSA number is missing' : '',
      missing(count(i.rows, (r) => blank(r.ssn)), 'NAPSA (SSN) number'),
      missing(count(i.rows, (r) => blank(r.nrc)), 'NRC number'),
      missing(count(i.rows, (r) => blank(r.dob)), 'date of birth'),
    ])
  },
}
