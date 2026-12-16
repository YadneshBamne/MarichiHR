import type { StatutoryBuilder } from './types'
import { blank, clean, count, csv, missing, money, ym } from './napsa-zm'

// Nigerian PAYE is filed with each state's internal revenue service; no official upload layout was checked, so this is a generic schedule.
export const ngPaye: StatutoryBuilder = {
  key: 'ng_paye',
  authority: 'State IRS (Nigeria)',
  label: 'Nigeria PAYE schedule (generic, not a state template)',
  country: 'NG',
  verified: false,
  source: 'https://lirs.net (Lagos LIRS; no official upload layout found)',
  build(i) {
    const body = csv([
      ['Employee Code', 'Tax ID (TIN)', 'Surname', 'First Name', 'Other Names', 'Gross Pay', 'Taxable Pay', 'Pension (Employee)', 'PAYE'],
      ...i.rows.map((r) => [r.employeeCode, r.tpin || '', r.lastName, r.firstName, r.otherNames || '', money(r.gross), money(r.taxable), money(r.napsaEmployee), money(r.paye)]),
    ])
    return {
      filename: `NG_PAYE_${ym(i)}.csv`, contentType: 'text/csv; charset=utf-8', body,
      notes: ['This is a generic schedule, not a state revenue service layout. Each state (for example Lagos LIRS) has its own schedule format; send the template for your state so a real builder can be made.'],
    }
  },
  validate(i) {
    return clean([
      blank(i.employer.tpin) ? 'the employer tax ID (TIN) is missing' : '',
      missing(count(i.rows, (r) => blank(r.tpin)), 'tax ID (TIN)'),
    ])
  },
}
