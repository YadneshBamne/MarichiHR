import type { StatutoryBuilder, StatutoryInput } from './types'
import { napsaZm } from './napsa-zm'
import { nhimaZm } from './nhima-zm'
import { zraPaye } from './zra-paye'
import { kraP10 } from './kra-p10'
import { ngPaye } from './ng-paye'

export * from './types'
export const BUILDERS: StatutoryBuilder[] = [napsaZm, nhimaZm, zraPaye, kraP10, ngPaye]
export const builderFor = (key: string) => BUILDERS.find((b) => b.key === key)

if (require.main === module) {
  const row = (n: number, nrc: string | null) => ({
    employeeCode: `EMP000${n}`, firstName: `First${n}`, lastName: n === 2 ? 'O"Neil, Jr' : `Last${n}`, nrc, ssn: `SSN${n}`, tpin: `100000000${n}`, dob: '1990-03-0' + n,
    basic: 6000.5, gross: 10000, taxable: 9000, paye: 1234.567, napsaEmployee: 500, napsaEmployer: 500, nhimaEmployee: 60.005, nhimaEmployer: 60, otherDeductions: 0, net: 8000,
  })
  const input: StatutoryInput = {
    employer: { name: 'Acme', tpin: '1000000000', napsaNumber: '123456', nhimaNumber: '654321', country: 'ZM' },
    period: { year: 2026, month: 3 }, currency: 'ZMW',
    rows: [row(1, '111111/11/1'), row(2, '222222/22/2'), row(3, null)],
  }
  const headers: Record<string, string> = { napsa_zm: 'Account Number,Year,Month,SSN,NRC', nhima_zm: 'Employer Number,Year,Month,Member Number', zra_paye: 'Employee Code,TPIN,NRC', kra_p10: 'PIN of Employee,Name of Employee', ng_paye: 'Employee Code,Tax ID (TIN)' }
  for (const b of BUILDERS) {
    const f = b.build(input)
    const lines = f.body.trim().split('\r\n')
    console.assert(f.body.startsWith(headers[b.key]), `${b.key} header`)
    console.assert(lines.length === 4, `${b.key} rows: ${lines.length}`)
    if (b.key.includes('paye') || b.key === 'kra_p10') console.assert(f.body.includes('1234.57') && !f.body.includes('1234.567'), `${b.key} amounts`); else console.assert((f.body.includes('10000.00') && f.body.includes('500.00')) || f.body.includes('6000.50'), `${b.key} amounts`)
    console.assert(f.filename.includes('2026-03'), `${b.key} filename`)
    console.assert(!b.verified && f.notes.length > 0 && b.source, `${b.key} notes`)
    console.assert(b.key === 'ng_paye' || b.key === 'kra_p10' || f.body.includes('"O""Neil, Jr"') || b.key === 'zra_paye', `${b.key} quoting`)
    if (b.key === 'napsa_zm') console.assert(lines[1].includes('01/03/1990'), 'napsa date DD/MM/YYYY')
    if (b.key === 'zra_paye') console.assert(f.body.includes('"O""Neil, Jr"'), 'zra quoting')
    if (b.key === 'kra_p10') console.assert(f.body.includes('"First2 O""Neil, Jr"'), 'kra quoting')
    const v = b.validate(input)
    if (b.key === 'napsa_zm' || b.key === 'zra_paye') console.assert(v.includes('1 person has no NRC number'), `${b.key} validate: ${v}`)
    else console.assert(v.every((m) => !m.includes('NRC') || b.key === 'nhima_zm'), `${b.key} validate ${v}`)
    console.assert(b.validate({ ...input, employer: { ...input.employer, napsaNumber: '', nhimaNumber: '', tpin: '' } }).some((m) => m.includes('employer')), `${b.key} employer msg`)
  }
  console.assert(builderFor('kra_p10') === kraP10 && !builderFor('x'), 'builderFor')
  console.log('statutory builders self-check done')
}
