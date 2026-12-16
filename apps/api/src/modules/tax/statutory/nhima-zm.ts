import type { StatutoryBuilder } from './types'
import { blank, clean, count, csv, dmy, missing, money, ym } from './napsa-zm'

const COLS = ['Employer Number', 'Year', 'Month', 'Member Number', 'NRC', 'Surname', 'First Name', 'Other Names', 'Date of Birth', 'Basic Salary', 'Employee Contribution', 'Employer Contribution']

export const nhimaZm: StatutoryBuilder = {
  key: 'nhima_zm',
  authority: 'NHIMA',
  label: 'NHIMA monthly contribution schedule',
  country: 'ZM',
  verified: false,
  source: 'https://enhima.nhima.co.zm (portal); fields from third-party descriptions only, no NHIMA template found',
  build(i) {
    const body = csv([
      COLS,
      ...i.rows.map((r) => [
        i.employer.nhimaNumber || '', i.period.year, i.period.month, '', r.nrc || '',
        r.lastName, r.firstName, r.otherNames || '', dmy(r.dob), money(r.basic), money(r.nhimaEmployee), money(r.nhimaEmployer),
      ]),
    ])
    return {
      filename: `NHIMA_${ym(i)}.csv`, contentType: 'text/csv; charset=utf-8', body,
      notes: [
        'No NHIMA template could be found. The columns come from third-party descriptions; check them against NHIMA\'s current schedule template before the first real upload.',
        'Member Number is left empty: MarichiHR does not hold each person\'s NHIMA member number yet.',
      ],
    }
  },
  validate(i) {
    return clean([
      blank(i.employer.nhimaNumber) ? 'the employer NHIMA number is missing' : '',
      missing(count(i.rows, (r) => blank(r.nrc)), 'NRC number'),
      missing(count(i.rows, (r) => blank(r.dob)), 'date of birth'),
      i.rows.length ? 'NHIMA member numbers are not stored yet, so that column will be empty' : '',
    ])
  },
}
