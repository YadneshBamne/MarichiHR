// A cell that starts with = + - @ (or a tab or return) runs as a formula when someone opens the file in Excel or Sheets, so a crafted name or reason could
// do harm. Such text gets a leading apostrophe. Plain numbers and phone-like text (digits, spaces, dots, brackets, dashes) are left alone.
export function formulaSafe(s: string): string {
  if (!/^[=+\-@\t\r]/.test(s)) return s
  if (/^[+-]?\d[\d\s().,-]*$/.test(s)) return s
  return `'${s}`
}

if (require.main === module) {
  console.assert(formulaSafe('=HYPERLINK("x")') === `'=HYPERLINK("x")`, 'formula is neutralised')
  console.assert(formulaSafe('@SUM(A1)') === `'@SUM(A1)` && formulaSafe('+1+1') === `'+1+1`, 'at-sign and plus formulas are neutralised')
  console.assert(formulaSafe('+260 97 1234567') === '+260 97 1234567' && formulaSafe('-12.50') === '-12.50', 'phone numbers and negative numbers stay')
  console.assert(formulaSafe('Mary') === 'Mary', 'plain text stays')
  console.log('csv ok')
}
