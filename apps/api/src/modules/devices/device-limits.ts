import type { Request, Response, NextFunction } from 'express'
import { clientIp } from '../../shared/utils/clientIp'

// Request limits for the terminal endpoints (/iclock and /hik). A terminal proves who it is by its serial number only, so these two layers keep
// the doors from being hammered or guessed at:
//   - per address and per serial: a terminal talks a few times a minute; far more than that is a fault or an attack
//   - failures: an address that keeps sending serials or tokens we do not know is slowed down hard (this is what guessing looks like)
// The counters live in this server's memory, not in Redis, on purpose: they must keep working when Redis is down, and the API runs as one
// instance. Behind a second instance each would count on its own, which only makes the limits twice as generous.
export const LIMITS = { perIp: 600, perSerial: 180, failuresPerIp: 30, windowMs: 60_000 }

const counts = new Map<string, { n: number; until: number }>()
function bump(key: string, windowMs = LIMITS.windowMs, now = Date.now()): number {
  const c = counts.get(key)
  if (!c || c.until <= now) { counts.set(key, { n: 1, until: now + windowMs }); return 1 }
  return ++c.n
}
const peek = (key: string, now = Date.now()) => { const c = counts.get(key); return c && c.until > now ? c.n : 0 }
const sweep = setInterval(() => { const now = Date.now(); for (const [k, v] of counts) if (v.until <= now) counts.delete(k) }, 60_000)
sweep.unref()

const serialIn = (req: Request) => String((req.query as any)?.SN ?? req.path.split('/').filter(Boolean)[0] ?? '').trim().toUpperCase().slice(0, 40)

export function deviceLimits(kind: 'adms' | 'hik') {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = clientIp(req), now = Date.now()
    const stop = () => { res.setHeader('Retry-After', '60'); res.status(429).type('text/plain').send('Too many requests') }
    if (peek(`dev:fail:${ip}`, now) >= LIMITS.failuresPerIp) return stop()
    if (bump(`dev:ip:${kind}:${ip}`, LIMITS.windowMs, now) > LIMITS.perIp) return stop()
    const serial = kind === 'adms' ? serialIn(req) : req.path.split('/').filter(Boolean)[0]?.toUpperCase().slice(0, 40)
    if (serial && bump(`dev:sn:${kind}:${serial}`, LIMITS.windowMs, now) > LIMITS.perSerial) return stop()
    res.on('finish', () => { if (res.statusCode === 403 || res.statusCode === 401 || res.statusCode === 404) bump(`dev:fail:${ip}`) })
    next()
  }
}

if (require.main === module) {
  const t = Date.now()
  for (let i = 0; i < 5; i++) bump('a', 1000, t)
  console.assert(peek('a', t) === 5 && peek('a', t + 1001) === 0, 'a window counts, then forgets')
  console.assert(bump('a', 1000, t + 1500) === 1, 'a new window starts at one')
  console.log('device limits ok')
}
