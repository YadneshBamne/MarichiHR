import type { StatutoryBuilder } from './types'
import { blank, clean, count, csv, missing, money, ym } from './napsa-zm'

// No ZRA upload layout could be found (TaxOnline template not public), so this is a plain, clearly labelled schedule.
export const zraPaye: StatutoryBuilder = {
  key: 'zra_paye',
  authority: 'ZRA',
  label: 'ZRA PAYE monthly schedule (generic, not a ZRA template)',
  country: 'ZM',
  verified: false,
  source: 'https://www.zra.org.zm (TaxOnline template not publicly available)',
  build(i) {
    const body = csv([
      ['Employee Code', 'TPIN', 'NRC', 'Surname', 'First Name', 'Other Names', 'Basic Pay', 'Gross Pay', 'Taxable Pay', 'PAYE'],
      ...i.rows.map((r) => [r.employeeCode, r.tpin || '', r.nrc || '', r.lastName, r.firstName, r.otherNames || '', money(r.basic), money(r.gross), money(r.taxable), money(r.paye)]),
    ])
    return {
      filename: `ZRA_PAYE_${ym(i)}.csv`, contentType: 'text/csv; charset=utf-8', body,
      notes: ['This is a generic schedule with all the facts, not ZRA\'s own layout (none could be found). Use it to fill in the ZRA TaxOnline PAYE return (ITF/P14 or P11) by hand, or send ZRA\'s template so a real builder can be made.'],
    }
  },
  validate(i) {
    return clean([
      blank(i.employer.tpin) ? 'the employer TPIN is missing' : '',
      missing(count(i.rows, (r) => blank(r.tpin)), 'TPIN (ZRA now requires it on PAYE returns)'),
      missing(count(i.rows, (r) => blank(r.nrc)), 'NRC number'),
    ])
  },
}
