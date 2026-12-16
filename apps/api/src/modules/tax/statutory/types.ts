// The facts a statutory upload file is built from (one month of one company's payroll). A builder turns this into the file an authority's portal accepts.
export interface StatutoryRow {
  employeeCode: string
  firstName: string
  lastName: string
  otherNames?: string
  nrc?: string | null // Zambian national registration card number
  ssn?: string | null // NAPSA social security number
  tpin?: string | null // tax payer identification number (ZRA TPIN, KRA PIN, TIN)
  dob?: string | null // YYYY-MM-DD
  hireDate?: string | null
  basic: number
  gross: number
  taxable: number
  paye: number
  napsaEmployee: number
  napsaEmployer: number
  nhimaEmployee: number
  nhimaEmployer: number
  otherDeductions: number
  net: number
}
export interface StatutoryInput {
  employer: { name: string; tpin?: string | null; napsaNumber?: string | null; nhimaNumber?: string | null; wcfcbNumber?: string | null; country: string }
  period: { year: number; month: number } // month 1-12
  currency: string
  rows: StatutoryRow[]
}
export interface StatutoryFile { filename: string; contentType: string; body: string; notes: string[] } // notes: plain-words warnings, for example "layout not yet confirmed against the authority's current template"
export interface StatutoryBuilder {
  key: string // napsa_zm | nhima_zm | zra_paye | kra_p10 | ...
  authority: string
  label: string
  country: string
  verified: boolean // true only if the layout comes from the authority's own document
  source: string // where the layout comes from (URL)
  build(i: StatutoryInput): StatutoryFile
  validate(i: StatutoryInput): string[] // plain-words problems, for example "3 people have no NRC number"
}
