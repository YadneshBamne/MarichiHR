import { Request } from 'express'

// The visitor's address for rate limits. `trust proxy` (TRUST_PROXY hops, default 1 in production) makes req.ip the address the nearest
// trusted proxy saw, which a visitor cannot fake. Locally there's no proxy and req.ip is the socket address.
// Cloudflare's CF-Connecting-IP is believed ONLY when TRUST_CF_CONNECTING_IP=true, for a host that really sits behind Cloudflare: on any other
// host anyone can send that header, pick a new value for every request and walk round the rate limits.
export function clientIp(req: Request): string {
  const cf = process.env.TRUST_CF_CONNECTING_IP === 'true' ? req.headers['cf-connecting-ip'] : undefined
  return (typeof cf === 'string' && cf) || req.ip || 'unknown'
}
