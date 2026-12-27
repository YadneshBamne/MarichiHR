// Reads the "---" header of a page. Forgiving on purpose: a value may contain colons or quotes.
export function parseFront(raw: string): { data: Record<string, string>; content: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!m) return { data: {}, content: raw }
  const data: Record<string, string> = {}
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i < 1) continue
    let v = line.slice(i + 1).trim()
    if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1)
    data[line.slice(0, i).trim()] = v
  }
  return { data, content: raw.slice(m[0].length) }
}
