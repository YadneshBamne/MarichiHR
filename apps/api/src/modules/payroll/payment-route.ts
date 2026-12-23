// How a person is paid decides which details matter: a bank account (bank file), a mobile money number (mobile money list) or nothing (cash).
export type Route = 'bank' | 'mobile_money' | 'cash'
export const routeOf = (e: any): Route => (e?.payMethod === 'mobile_money' ? 'mobile_money' : e?.payMethod === 'cash' ? 'cash' : 'bank')
export function routeState(e: any): { route: Route; hasDetails: boolean; verified: boolean } {
  const route = routeOf(e)
  if (route === 'cash') return { route, hasDetails: true, verified: true }
  if (route === 'mobile_money') return { route, hasDetails: !!(e.momoNetwork && e.momoNumber), verified: !!e.momoVerified }
  return { route, hasDetails: !!(e.bankName && e.bankAccountNo), verified: !!e.bankVerified }
}
// In words, for a warning on a payslip or a checklist
export function routeProblem(e: any): string | null {
  const s = routeState(e)
  if (s.route === 'cash') return null
  const what = s.route === 'bank' ? 'bank' : 'mobile money'
  if (!s.hasDetails) return `No ${what} details`
  if (!s.verified) return `${what === 'bank' ? 'Bank' : 'Mobile money'} details not checked yet`
  return null
}
if (require.main === module) {
  console.assert(routeOf({}) === 'bank' && routeOf({ payMethod: 'mobile_money' }) === 'mobile_money' && routeOf({ payMethod: 'cash' }) === 'cash', 'routes')
  console.assert(routeProblem({ payMethod: 'cash' }) === null && routeProblem({}) === 'No bank details', 'cash needs nothing, a bank person without details has a problem')
  console.assert(routeProblem({ payMethod: 'mobile_money', momoNetwork: 'mtn', momoNumber: 'x' }) === 'Mobile money details not checked yet', 'unchecked momo')
  console.assert(routeProblem({ payMethod: 'mobile_money', momoNetwork: 'mtn', momoNumber: 'x', momoVerified: true }) === null, 'checked momo is fine')
  console.log('payment route ok')
}
