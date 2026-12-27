import express, { Router } from 'express'
import fs from 'fs'
import path from 'path'

// The documentation website, served by the API at /docs (the same service that answers /api/v1/docs, the integration API guide).
// The site is a static export of apps/api/docs-site (Next.js, basePath /docs). It is built into the image at deploy time by the Dockerfile
// and by `npm run build:docs`; this router only hands out the finished files. No sign-in is needed to read it.
const ROOT = path.resolve(__dirname, '../../../docs-site/out') // works from src/ and from dist/

// The pages load their own scripts and styles from this server only. Next.js writes small inline scripts into every page, so 'unsafe-inline'
// is needed for scripts here; nothing is loaded from any other site, and the page can't be framed.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

export function docsSiteRouter(root = ROOT): Router {
  const r = Router()
  r.use((_req, res, next) => { res.setHeader('Content-Security-Policy', CSP); next() })
  if (!fs.existsSync(path.join(root, 'index.html'))) {
    r.use((_req, res) => res.status(404).type('text').send('The documentation site has not been built. Run: npm run build:docs'))
    return r
  }
  r.use(express.static(root, {
    index: 'index.html', redirect: true, extensions: ['html'], fallthrough: true,
    setHeaders(res, file) {
      // hashed build files never change; pages are re-checked every few minutes
      res.setHeader('Cache-Control', /[\\/]_next[\\/]static[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=300')
    },
  }))
  r.use((_req, res) => res.status(404).sendFile(path.join(root, '404.html'), (e) => { if (e) res.type('text').send('Page not found') }))
  return r
}

if (require.main === module) {
  // self-check: a tiny server over a throw-away folder
  const os = require('os'), http = require('http')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-'))
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>home</h1>'); fs.writeFileSync(path.join(dir, '404.html'), '<h1>nope</h1>')
  fs.mkdirSync(path.join(dir, 'a')); fs.writeFileSync(path.join(dir, 'a', 'index.html'), '<h1>a</h1>')
  const app = express(); app.use('/docs', docsSiteRouter(dir))
  const srv = http.createServer(app).listen(0, async () => {
    const base = `http://127.0.0.1:${srv.address().port}`
    const get = (p: string) => fetch(base + p, { redirect: 'manual' })
    console.assert((await (await get('/docs/')).text()).includes('home'), 'home served')
    console.assert((await (await get('/docs/a/')).text()).includes('<h1>a</h1>'), 'page served')
    console.assert((await get('/docs/a')).status === 301 || (await get('/docs/a')).status === 200, 'no-slash page redirects or serves')
    const miss = await get('/docs/zzz/')
    console.assert(miss.status === 404 && (await miss.text()).includes('nope'), 'unknown page answers 404 with the 404 page')
    console.assert((await get('/docs/')).headers.get('content-security-policy')?.includes("frame-ancestors 'none'"), 'security header set')
    srv.close(); fs.rmSync(dir, { recursive: true }); console.log('docs site router ok')
  })
}
