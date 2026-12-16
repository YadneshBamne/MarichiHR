// An SMS provider. Credentials are per company (stored encrypted); `cfg` holds the values of the fields the provider asks for.
export type Fetch = typeof fetch
export interface SmsProvider {
  key: string
  name: string
  fields: { key: string; label: string; secret?: boolean; help?: string; required?: boolean }[]
  send(cfg: Record<string, string>, to: string, text: string, f?: Fetch): Promise<{ id?: string }>
  test(cfg: Record<string, string>, f?: Fetch): Promise<{ ok: boolean; message: string }>
}
