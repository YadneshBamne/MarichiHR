// Plain-http forwarder for biometric terminals that cannot use https (some Hikvision, ZKTeco, eSSL, Timmy).
// The terminal posts to this small server over plain http; every request is passed on, unchanged, to the real MarichiHR API over https.
// It stores nothing and logs no bodies. Only the terminal paths are passed on; everything else answers 404.
//
//   UPSTREAM=https://marichihrapi-production.up.railway.app PORT=80 node forwarder.js
//   node forwarder.js --selfcheck        (runs a local test with a pretend API)
// Needs only Node 18 or newer. No packages.
const http = require('http')
const https = require('https')

const ALLOWED = [/^\/hik\/[A-Za-z0-9._%-]{4,60}\/[0-9a-f]{24}$/, /^\/iclock\/(cdata|getrequest|devicecmd)$/] // Hikvision, ZKTeco/eSSL
const MAX_BYTES = 8 * 1024 * 1024
const PASS_HEADERS = ['content-type', 'content-length', 'user-agent', 'accept']

function makeServer(upstream) {
  const target = new URL(upstream)
  const lib = target.protocol === 'https:' ? https : http
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    if (req.method === 'GET' && url.pathname === '/health') return void res.writeHead(200).end('ok')
    if (!ALLOWED.some((r) => r.test(url.pathname))) return void res.writeHead(404).end('not found')
    const headers = Object.fromEntries(PASS_HEADERS.filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]))
    headers['x-forwarded-for'] = req.socket.remoteAddress || ''
    headers.host = target.host
    let size = 0
    const up = lib.request({ protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path: url.pathname + url.search, headers, timeout: 15000 }, (r) => {
      res.writeHead(r.statusCode || 502, { 'content-type': r.headers['content-type'] || 'text/plain' })
      r.pipe(res)
    })
    // a terminal retries until it hears 200, so any failure here (502) means "try again later", never a lost event
    up.on('timeout', () => up.destroy(new Error('timeout')))
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end('upstream unavailable') })
    req.on('data', (c) => { size += c.length; if (size > MAX_BYTES) { up.destroy(); res.writeHead(413).end('too large'); req.destroy() } })
    req.pipe(up)
  })
}
module.exports = { makeServer }

if (require.main === module) {
  if (process.argv.includes('--selfcheck')) {
    const assert = require('assert')
    const seen = []
    const api = http.createServer((q, s) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { seen.push({ m: q.method, u: q.url, t: q.headers['content-type'], b }); s.writeHead(q.url.startsWith('/hik/DOWN') ? 503 : 200, { 'content-type': 'text/plain' }); s.end('OK') }) }).listen(0, async () => {
      const fw = makeServer(`http://127.0.0.1:${api.address().port}`).listen(0, async () => {
        const call = (method, path, body, type = 'application/json') => new Promise((ok) => { const r = http.request({ port: fw.address().port, method, path, headers: { 'content-type': type } }, (s) => { let t = ''; s.on('data', (c) => (t += c)); s.on('end', () => ok({ status: s.statusCode, text: t })) }); r.end(body) })
        const tok = 'a'.repeat(24)
        const a = await call('POST', `/hik/HIK12345/${tok}`, '{"x":1}')
        assert(a.status === 200 && seen[0].m === 'POST' && seen[0].u === `/hik/HIK12345/${tok}` && seen[0].b === '{"x":1}' && seen[0].t === 'application/json', 'hikvision passed on unchanged')
        const b = await call('POST', '/iclock/cdata?SN=AB12&table=ATTLOG', '7\t2026-12-16 10:00:00\t0\t1', 'text/plain')
        assert(b.status === 200 && seen[1].u === '/iclock/cdata?SN=AB12&table=ATTLOG' && seen[1].b.startsWith('7\t'), 'zkteco passed on with its query')
        const c = await call('GET', '/api/v1/employees')
        assert(c.status === 404 && seen.length === 2, 'other paths are not passed on')
        const d = await call('GET', '/health')
        assert(d.status === 200 && seen.length === 2, 'health answered locally')
        const e = await call('POST', `/hik/DOWN1234/${tok}`, '{}')
        assert(e.status === 503, 'an upstream error status is passed back so the terminal retries')
        api.close(); const dead = makeServer('http://127.0.0.1:1').listen(0, async () => { const f = await new Promise((ok) => { const r = http.request({ port: dead.address().port, method: 'POST', path: `/hik/HIK12345/${tok}` }, (s) => { s.resume(); ok(s.statusCode) }); r.end('{}') }); assert(f === 502, 'API unreachable answers 502'); console.log('forwarder self-check passed'); dead.close(); fw.close() })
      })
    })
  } else {
    const upstream = process.env.UPSTREAM
    if (!upstream) { console.error('Set UPSTREAM to the https address of the MarichiHR API'); process.exit(1) }
    makeServer(upstream).listen(Number(process.env.PORT) || 80, () => console.log(`Forwarding terminal paths to ${new URL(upstream).origin}`))
  }
}
