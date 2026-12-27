import { Router } from 'express'
import { openapi, EVENTS } from './openapi'

// The public guide to the integration API: /api/v1/docs (a readable page) and /api/v1/docs/openapi.json (for Postman, Swagger and code generators).
// No key is needed to read it. The page is built on the server from the same OpenAPI description, so it needs no outside script.
export const docsRouter = Router()

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
// A little markdown: **bold**, `code`, paragraphs
const md = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').split(/\n\n/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('')
const deref = (o: any): any => (o && o.$ref ? (openapi.components.schemas as any)[String(o.$ref).split('/').pop()!] : o)

function fields(schema: any, indent = 0): string {
  const s = deref(schema)
  if (!s) return ''
  if (s.type === 'array') return `<div class="f"><span class="t">list of</span></div>${fields(s.items, indent + 1)}`
  if (!s.properties) return ''
  const req = new Set<string>(s.required ?? [])
  return Object.entries<any>(s.properties).map(([k, v]) => {
    const d = deref(v)
    const type = d.$ref ? 'object' : Array.isArray(d.type) ? d.type.join(' or ') : d.type === 'array' ? `list of ${deref(d.items)?.type ?? 'object'}` : d.type
    const extra = [d.enum && `one of ${d.enum.join(', ')}`, d.format, d.default !== undefined && `default ${d.default}`, d.maxLength && `up to ${d.maxLength} characters`].filter(Boolean).join(', ')
    const nested = d.properties || d.type === 'array' ? fields(d, indent + 1) : ''
    return `<div class="f" style="margin-left:${indent * 18}px"><code>${esc(k)}</code> <span class="t">${esc(type)}${req.has(k) ? ', required' : ''}${extra ? ', ' + esc(extra) : ''}</span>${d.description ? `<div class="d">${esc(d.description)}</div>` : ''}</div>${nested}`
  }).join('')
}

function page(): string {
  const ops = Object.entries<any>(openapi.paths).flatMap(([path, methods]) => Object.entries<any>(methods).map(([method, op]) => ({ path, method, op })))
  const nav = ops.map((o) => `<a href="#${o.op.operationId}"><b class="m ${o.method}">${o.method.toUpperCase()}</b> ${esc(o.path)}</a>`).join('')
  const body = ops.map(({ path, method, op }) => {
    const params = (op.parameters ?? []).map((p: any) => `<div class="f"><code>${esc(p.name)}</code> <span class="t">${esc(p.in)}${p.required ? ', required' : ''}, ${esc(p.schema?.type)}${p.schema?.enum ? ': ' + p.schema.enum.join(' or ') : ''}</span><div class="d">${esc(p.description ?? '')}</div></div>`).join('')
    const reqBody = op.requestBody ? `<h4>Send</h4>${fields(op.requestBody.content['application/json'].schema)}` : ''
    const res = Object.entries<any>(op.responses).map(([code, r]) => {
      const sch = r.content?.['application/json']?.schema
      return `<div class="r"><b class="c c${code[0]}">${code}</b> ${esc(r.description)}${sch && Number(code) < 300 ? fields(sch) : ''}</div>`
    }).join('')
    return `<section id="${op.operationId}"><h3><b class="m ${method}">${method.toUpperCase()}</b> ${esc(path)}</h3><div class="sum">${esc(op.summary)}</div>${md(op.description ?? '')}${params ? `<h4>Options</h4>${params}` : ''}${reqBody}<h4>Answers</h4>${res}</section>`
  }).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MarichiHR Integration API</title><style>
body{margin:0;font:15px/1.55 system-ui,Segoe UI,Arial,sans-serif;color:#252523;background:#f6f1e8}
.wrap{max-width:1000px;margin:0 auto;padding:32px 20px 80px;display:grid;grid-template-columns:230px 1fr;gap:28px}
nav{position:sticky;top:20px;align-self:start;display:grid;gap:2px;font-size:13px}nav a{color:#252523;text-decoration:none;padding:5px 8px;border-radius:8px}nav a:hover{background:#fff}
h1{font-size:30px;margin:0 0 4px}h2{margin:34px 0 8px;font-size:20px;border-bottom:2px solid #f6c343;padding-bottom:4px}h3{font-size:17px;margin:0 0 4px}h4{margin:14px 0 4px;font-size:12px;text-transform:uppercase;color:#777;letter-spacing:.05em}
section{background:#fff;border-radius:16px;padding:18px 20px;margin:14px 0;box-shadow:0 1px 3px rgba(0,0,0,.08)}.sum{font-weight:600;margin-bottom:6px}
code{background:#f1ece0;padding:1px 6px;border-radius:6px;font-size:13px}.m{display:inline-block;min-width:54px;text-align:center;border-radius:6px;padding:1px 6px;font-size:11px;color:#fff;background:#555}
.get{background:#2e7d4f}.post{background:#2f6df6}.patch{background:#b9770e}.f{padding:3px 0}.t{color:#777;font-size:12.5px}.d{color:#555;font-size:13px;margin-left:2px}.r{padding:4px 0}
.c{display:inline-block;min-width:34px;text-align:center;border-radius:6px;font-size:12px;padding:0 6px}.c2{background:#cfeed5}.c4{background:#fbe6a6}.ev{display:flex;flex-wrap:wrap;gap:6px}
.top a{color:#2f6df6}@media(max-width:800px){.wrap{grid-template-columns:1fr}nav{position:static}}</style></head><body><div class="wrap"><nav><b>Calls</b>${nav}<a href="#webhooks"><b>Webhooks</b></a></nav><main>
<h1>${esc(openapi.info.title)}</h1><div class="top">Version ${esc(openapi.info.version)} &middot; <a href="/api/v1/docs/openapi.json">Download the OpenAPI file</a> (for Postman or Swagger) &middot; <a href="/docs/">Full documentation</a></div>
${md(openapi.info.description)}<h2>Calls</h2>${body}
<h2 id="webhooks">Webhooks</h2>${md('MarichiHR calls an address you give it when something happens. The body looks like `{ "id", "type", "createdAt", "data" }`.')}${md(openapi['x-webhook-signature'])}
<div class="ev">${EVENTS.map((e) => `<code>${e}</code>`).join('')}</div></main></div></body></html>`
}

docsRouter.get('/openapi.json', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=300'); res.json(openapi) })
docsRouter.get('/', (_req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
  res.setHeader('Cache-Control', 'public, max-age=300')
  res.type('html').send(page())
})

if (require.main === module) {
  const html = page()
  console.assert(html.includes('listEmployees') && html.includes('applyLeave') && html.includes('sendPunches') && html.includes('leave.request.approved'), 'every call and event is on the page')
  console.assert(!/<script/i.test(html), 'no script on the page')
  console.log('docs ok', html.length)
}
