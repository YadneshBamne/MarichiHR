import type { StatutoryBuilder } from './types'
import { blank, clean, count, csv, missing, money, ym } from './napsa-zm'

// Column order follows KRA's own step-by-step guide for the Simplified PAYE return, Sheet B (Employee Details).
// The guide names the fields but not the exact CSV header text, so verified stays false.
const COLS = [
  'PIN of Employee', 'Name of Employee', 'Resident Status', 'Person with Disability', 'Total Cash Pay', 'Value of Car Benefit', 'Value of Meals',
  'Value of Non-Cash Benefits', 'Value of Housing', 'Other Benefits', 'SHIF', 'NSSF and Other Pension', 'Post Retirement Medical Fund',
  'Mortgage Interest', 'Affordable Housing Levy', 'Personal Relief', 'Insurance Relief', 'Self Assessed PAYE',
]

export const kraP10: StatutoryBuilder = {
  key: 'kra_p10',
  authority: 'KRA',
  label: 'KRA simplified PAYE return, Sheet B employee details (CSV import)',
  country: 'KE',
  verified: false,
  source: 'https://www.kra.go.ke/images/publications/STEP-BY-STEP-GUIDE-FOR-THE-SIMPLIFIED-PAYE-RETURN.pdf',
  build(i) {
    const body = csv([
      COLS,
      ...i.rows.map((r) => [
        r.tpin || '', `${r.firstName} ${r.otherNames ? r.otherNames + ' ' : ''}${r.lastName}`, 'Resident', 'No', money(r.gross), '0.00', '0.00', '0.00', '0.00', '0.00',
        money(r.nhimaEmployee), money(r.napsaEmployee), '0.00', '0.00', '0.00', '2400.00', '0.00', money(r.paye),
      ]),
    ])
    return {
      filename: `KRA_PAYE_SheetB_${ym(i)}.csv`, contentType: 'text/csv; charset=utf-8', body,
      notes: [
        'KRA\'s guide lists these fields but its sample CSV was not available; compare the header row with KRA\'s sample CSV (kra.go.ke/publications) before the first real upload.',
        'Assumed for everyone: resident, not a person with disability, personal relief 2,400, and no car, meals, housing, mortgage, medical fund, insurance or housing levy amounts. Fix these in the file if they do not apply. Pension is taken from the NSSF amount and SHIF from the health contribution.',
      ],
    }
  },
  validate(i) {
    return clean([
      blank(i.employer.tpin) ? 'the employer KRA PIN is missing' : '',
      missing(count(i.rows, (r) => blank(r.tpin)), 'KRA PIN'),
    ])
  },
}
