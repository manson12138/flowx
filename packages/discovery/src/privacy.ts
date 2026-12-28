// Directory providers select public fields first. Scrub common credential forms in
// free text and explicit workflow/debug reads as a second line of defence.
const privateKey = /password|passwd|authorization|cookie|secret|token|api[-_]?key|credential|private[-_]?key/i
export const hidden = '[Flowx redacted credential]'

// Host storage errors may contain paths, arbitrary configuration values or SQL.
export function readMetadata<T>(read: () => T): T {
  try { return read() } catch { throw new Error('Cannot read runtime metadata. Check local services.') }
}

export function safeText(text: string) {
  return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, hidden)
    .replace(/\b(?:Basic|Bearer)\s+[^\s"',;]+/gi, hidden)
    .replace(/\b(?:sk-[\w-]{12,}|(?:gh[pousr]_|github_pat_)[\w-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, hidden)
    .replace(/(https?:\/\/)[^\s/]+:[^\s/]+@/gi, '$1' + hidden + '@')
    .replace(/((?:password|passwd|authorization|cookie|secret|token|api[-_]?key|credential|private[-_]?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi, '$1' + hidden)
}

export function redact(key: string, value: unknown) {
  return privateKey.test(key) ? hidden : typeof value === 'string' ? safeText(value) : value
}

export function serialize(value: unknown) {
  return JSON.stringify(value, redact)
}
