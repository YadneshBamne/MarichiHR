// A client for any service that speaks the common "OpenAI-compatible" chat format (Groq, OpenRouter, Together, Gemini's compatibility address, Ollama, vLLM...).
// The assistant loop is written for Claude's message shapes, so this translates them both ways: our tools become function tools, the model's tool calls
// become tool_use blocks, and the answers to them come back as tool messages. Nothing else in the assistant changes.
export type OpenAIConfig = { baseUrl: string; apiKey: string }

export function toOpenAI(p: { system: string; tools: any[]; messages: any[] }) {
  const messages: any[] = [{ role: 'system', content: p.system }]
  for (const m of p.messages) {
    if (typeof m.content === 'string') { messages.push({ role: m.role, content: m.content }); continue }
    if (m.role === 'assistant') {
      const text = m.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n')
      const calls = m.content.filter((b: any) => b.type === 'tool_use').map((b: any) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }))
      messages.push({ role: 'assistant', content: text || null, ...(calls.length && { tool_calls: calls }) })
    } else {
      for (const b of m.content) if (b.type === 'tool_result') messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? null) })
    }
  }
  const tools = p.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }))
  return { messages, ...(tools.length && { tools, tool_choice: 'auto' }) }
}

export function fromOpenAI(res: any) {
  const msg = res?.choices?.[0]?.message ?? {}
  const content: any[] = []
  if (msg.content) content.push({ type: 'text', text: String(msg.content) })
  for (const c of msg.tool_calls ?? []) {
    let input: any = {}
    try { input = JSON.parse(c.function?.arguments || '{}') } catch { input = {} }
    content.push({ type: 'tool_use', id: c.id, name: c.function?.name, input })
  }
  const calls = (msg.tool_calls ?? []).length > 0
  return { content, stop_reason: calls ? 'tool_use' : res?.choices?.[0]?.finish_reason === 'content_filter' ? 'refusal' : 'end_turn' }
}

export function openAIClient(cfg: OpenAIConfig, fetchFn: typeof fetch = fetch) {
  return {
    messages: {
      create: async (p: any) => {
        const body = JSON.stringify({ model: p.model, max_tokens: Math.min(p.max_tokens ?? 1024, 2048), temperature: 0.2, ...toOpenAI(p) })
        for (let attempt = 0; ; attempt++) {
          const r = await fetchFn(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(45_000) })
          const j: any = await r.json().catch(() => null)
          if (r.ok) return fromOpenAI(j) as any
          // models sometimes write a malformed tool call: one more try usually fixes it
          if (attempt === 0 && (r.status === 500 || j?.error?.code === 'tool_use_failed')) continue
          // a short rate-limit pause (the free tiers have a per-minute cap): wait it out once
          const wait = Number(r.headers.get('retry-after'))
          if (attempt < 2 && r.status === 429 && wait > 0 && wait <= 6) { await new Promise((ok) => setTimeout(ok, wait * 1000 + 200)); continue }
          // never put the request (it holds the key) in an error: only the status and the service's own words
          const err: any = new Error(`The model service answered ${r.status}${j?.error?.message ? `: ${String(j.error.message).slice(0, 200)}` : ''}`)
          err.status = r.status
          throw err
        }
      },
    },
  }
}

if (require.main === module) {
  const tools = [{ name: 'get_x', description: 'd', input_schema: { type: 'object', properties: {}, required: [] } }]
  const a = toOpenAI({ system: 'S', tools, messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'get_x', input: { a: 1 } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: { days: 3 } }] }] })
  console.assert(a.messages.length === 4 && a.messages[0].role === 'system' && a.messages[2].tool_calls[0].function.arguments === '{"a":1}', 'assistant tool call translated')
  console.assert(a.messages[3].role === 'tool' && a.messages[3].tool_call_id === 't1' && a.messages[3].content === '{"days":3}', 'tool result becomes a tool message')
  console.assert((a as any).tools[0].function.name === 'get_x' && (a as any).tool_choice === 'auto', 'tools become functions')
  const b = fromOpenAI({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'get_x', arguments: '{"q":2}' } }] } }] })
  console.assert(b.stop_reason === 'tool_use' && b.content[0].type === 'tool_use' && (b.content[0] as any).input.q === 2, 'tool call comes back as tool_use')
  console.assert(fromOpenAI({ choices: [{ finish_reason: 'stop', message: { content: 'Hello' } }] }).stop_reason === 'end_turn', 'plain answer ends the turn')
  console.assert((fromOpenAI({ choices: [{ message: { tool_calls: [{ id: 'z', function: { name: 'n', arguments: '{bad' } }] } }] }).content[0] as any).input && true, 'bad arguments do not crash')
  console.log('assistant openai adapter ok')
}
