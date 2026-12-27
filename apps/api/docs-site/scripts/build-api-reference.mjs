// Writes content/integration/api-reference.md from the OpenAPI file (public/downloads/marichihr-integration-openapi.json), so the page can never
// disagree with the API. The file is made from apps/api/src/modules/automation/openapi.ts by `npm run openapi` in apps/api.
import fs from 'node:fs'
import path from 'node:path'

const spec = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'downloads', 'marichihr-integration-openapi.json'), 'utf8'))
const schemas = spec.components.schemas
const deref = (s) => (s && s.$ref ? schemas[s.$ref.split('/').pop()] : s)
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const typeOf = (s) => {
  const d = deref(s)
  if (!d) return ''
  if (s.$ref) return `object (${s.$ref.split('/').pop()})`
  if (Array.isArray(d.type)) return d.type.join(' or ')
  if (d.type === 'array') return `list of ${s.items?.$ref ? s.items.$ref.split('/').pop() : deref(s.items)?.type ?? 'items'}`
  return [d.type, d.enum && `one of ${d.enum.join(', ')}`, d.format && d.format, d.default !== undefined && `default ${d.default}`, d.maxLength && `up to ${d.maxLength} characters`].filter(Boolean).join(', ')
}
const rows = (schema) => {
  const d = deref(schema)
  if (!d?.properties) return ''
  const req = new Set(d.required ?? [])
  return ['| Field | Type | Required | What it is |', '| --- | --- | --- | --- |', ...Object.entries(d.properties).map(([k, v]) => `| \`${k}\` | ${cell(typeOf(v))} | ${req.has(k) ? 'yes' : 'no'} | ${cell(deref(v)?.description ?? v.description)} |`)].join('\n')
}
const body = (schema) => {
  const d = deref(schema)
  if (d?.type === 'array') return `A list. Each item:\n\n${rows(d.items)}`
  const top = rows(schema)
  // the one wrapper that matters: { data: [...] } or { data: {...} }
  const nested = Object.entries(d?.properties ?? {}).filter(([, v]) => v.type === 'array' && (v.items?.$ref || v.items?.properties)).map(([k, v]) => `\nThe \`${k}\` list holds items like this:\n\n${rows(v.items)}`)
  const obj = Object.entries(d?.properties ?? {}).filter(([, v]) => v.type === 'object' && v.properties).map(([k, v]) => `\nThe \`${k}\` object:\n\n${rows(v)}`)
  return top + nested.join('') + obj.join('')
}

const out = []
out.push(`---
title: API reference
description: Every call of the integration API, field by field, generated from the OpenAPI file so it always matches the API.
order: 3
---

**In short.** This page lists every call of the integration API with its address, the permission (scope) it needs, what you send, what you get back and what can go wrong. It is generated from the same OpenAPI file that the API publishes, so it cannot drift from the real thing. For a guided tour with copy-and-paste examples read [the REST API guide](/integration/rest-api); for events the system sends to you read [Webhooks](/integration/webhooks).

> **Tip:** Download the machine-readable version for Postman, Swagger or a code generator: [the OpenAPI file](/downloads/marichihr-integration-openapi.json). The live API serves the same file at \`/api/v1/docs/openapi.json\`.

## How it works

${spec.info.description.replace('See the Webhooks section at the end of this document.', 'See the webhook section below.').replace('(see the Sandbox section)', '(see [the test company](/operations/sandbox))')}

All addresses below start with \`/api/v1/integration\`. For example, \`GET /employees\` is \`GET https://<api-host>/api/v1/integration/employees\`.
`)
out.push('## Calls\n')
out.push('| Call | What it does | Scope |', '| --- | --- | --- |')
const ops = Object.entries(spec.paths).flatMap(([p, m]) => Object.entries(m).map(([method, op]) => ({ p, method, op })))
const scopeOf = (op) => /Scope: `([^`]+)`/.exec(op.description ?? '')?.[1] ?? ''
for (const { p, method, op } of ops) out.push(`| \`${method.toUpperCase()} ${p}\` | ${cell(op.summary)} | \`${scopeOf(op)}\` |`)
out.push('')
for (const { p, method, op } of ops) {
  out.push(`### ${method.toUpperCase()} ${p}\n`)
  out.push(`**${op.summary}.** ${(op.description ?? '').replace(/ ?Scope: `[^`]+`\.?/, '')}\n`)
  out.push(`Permission needed: \`${scopeOf(op)}\`.\n`)
  if (op.parameters?.length) {
    out.push('**Options**\n', '| Name | Where | Type | Required | What it is |', '| --- | --- | --- | --- | --- |')
    for (const q of op.parameters) out.push(`| \`${q.name}\` | ${q.in} | ${cell(typeOf(q.schema))} | ${q.required ? 'yes' : 'no'} | ${cell(q.description)} |`)
    out.push('')
  }
  if (op.requestBody) out.push('**Send**\n', body(op.requestBody.content['application/json'].schema), '')
  out.push('**Answers**\n', '| Status | Meaning |', '| --- | --- |')
  for (const [code, r] of Object.entries(op.responses)) out.push(`| ${code} | ${cell(r.description)} |`)
  out.push('')
  const ok = Object.entries(op.responses).find(([c]) => Number(c) < 300)?.[1]?.content?.['application/json']?.schema
  if (ok) out.push('**What comes back**\n', body(ok), '')
}
out.push('## Objects\n', 'The shapes used above.\n')
for (const [name, s] of Object.entries(schemas)) {
  if (name === 'WebhookEvent') continue
  out.push(`### ${name}\n`, rows(s) || cell(s.description ?? ''), '')
}
out.push('## Webhook events\n', `MarichiHR can also call you when something happens. There are ${Object.keys(spec.webhooks).length} events, and each is delivered as a signed request. See [Webhooks](/integration/webhooks) for the list with timing, the payload, the signature and how to verify it.\n`)
out.push(Object.keys(spec.webhooks).map((e) => `\`${e}\``).join(', '), '')
out.push('\n> **Note:** ' + String(spec['x-webhook-signature'] ?? '').replace(/\n/g, ' '), '')
fs.writeFileSync(path.join(process.cwd(), 'content', 'integration', 'api-reference.md'), out.join('\n'))
console.log('api reference written')
