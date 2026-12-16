import type { NextFunction, Request, Response } from 'express'

// A few seconds of memory for the heavy read screens (dashboard, approvals inbox, sidebar counts, org chart).
//  - the same person asking the same thing again within the window gets the same answer (refresh storms, polling);
//  - requests that arrive while the first one is still being worked out wait for it instead of repeating the work;
//  - any change made in the company (POST/PUT/PATCH/DELETE) drops that company's saved answers at once, so a person
//    who approves something and reloads never sees the old number. With several servers each keeps its own memory, so
//    a change made on another server can show up to `ttlMs` late: keep the window short.
const store = new Map<string, { exp: number; body: unknown }>()
const flights = new Map<string, Promise<unknown | undefined>>()
const versions = new Map<string, number>()

export const bumpTenant = (tenantId: string) => { versions.set(tenantId, (versions.get(tenantId) ?? 0) + 1) }

/** Mount once before the routers: every write in a company invalidates that company's saved answers. */
export function invalidateOnWrite(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const bump = () => { const t = (req as any).user?.tenantId; if (t) bumpTenant(t) }
    res.on('finish', bump) // after the change is saved
    res.on('close', bump)
  }
  next()
}

export function shortCache(ttlMs = 3000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const u = (req as any).user as { tenantId: string; userId: string } | undefined
    if (!u || req.method !== 'GET') return next()
    const key = `${u.tenantId}:${versions.get(u.tenantId) ?? 0}:${u.userId}:${req.originalUrl}`
    const hit = store.get(key)
    if (hit && hit.exp > Date.now()) return void res.json(hit.body)
    const waiting = flights.get(key)
    if (waiting) { waiting.then((b) => (b === undefined ? next() : res.json(b))); return }
    let done!: (b: unknown | undefined) => void
    const flight = new Promise<unknown | undefined>((r) => { done = r })
    flights.set(key, flight)
    const send = res.json.bind(res)
    res.json = (body: unknown) => {
      if (res.statusCode === 200) {
        store.set(key, { exp: Date.now() + ttlMs, body })
        if (store.size > 4000) for (const [k, v] of store) if (v.exp < Date.now()) store.delete(k)
        done(body)
      } else done(undefined)
      flights.delete(key)
      return send(body)
    }
    res.on('close', () => { if (flights.get(key) === flight) { flights.delete(key); done(undefined) } })
    next()
  }
}

if (require.main === module) {
  const calls: string[] = []
  const mk = (): any => { const r: any = { statusCode: 200, on() {}, json(b: unknown) { calls.push(JSON.stringify(b)); return r } }; return r }
  const run = (user: any) => { const req: any = { method: 'GET', originalUrl: '/x', user }, res = mk(); let ran = false; shortCache(1000)(req, res, () => { ran = true; res.json({ n: calls.length }) }); return ran }
  console.assert(run({ tenantId: 't', userId: 'a' }) === true, 'first call runs the handler')
  console.assert(run({ tenantId: 't', userId: 'a' }) === false, 'second call is answered from memory')
  console.assert(run({ tenantId: 't', userId: 'b' }) === true, 'another person gets their own answer')
  bumpTenant('t')
  console.assert(run({ tenantId: 't', userId: 'a' }) === true, 'a change in the company clears the saved answer')
  console.log('shortCache ok')
}
