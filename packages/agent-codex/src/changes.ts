import { isAbsolute, relative } from 'node:path'
import type { FileChange } from '@flowx/agent'
import { hidden, safeText } from '@flowx/discovery/privacy'
import type { Payload } from './rpc.ts'

// Git quotes non-ASCII paths with octal UTF-8 bytes.
function gitPath(header: string) {
  let path = header.split('\t', 1)[0]
  if (path.startsWith('"')) {
    try {
      path = JSON.parse(path.replace(/(?:\\[0-7]{3})+/g, bytes =>
        Buffer.from(bytes.split('\\').slice(1).map(n => parseInt(n, 8))).toString()))
    } catch { /* Keep the literal path if the header isn't C-quoted. */ }
  }
  return path.replace(/^[ab]\//, '')
}

// Preserve line numbers and diff markers. The old and new file can enter
// and leave a multiline key on different rows of the same patch.
function patchRedactor() {
  let oldKey = false, newKey = false
  return (sign: string, source: string) => {
    const inside = (sign !== '+' && oldKey) || (sign !== '-' && newKey)
    if (!inside && !source.includes('-----BEGIN ')) return safeText(source)
    let open = inside, mask = inside
    for (const [, marker] of source.matchAll(/-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/g)) {
      open = marker === 'BEGIN'
      mask ||= open
    }
    if (!mask) return safeText(source)
    if (sign !== '+') oldKey = open
    if (sign !== '-') newKey = open
    return hidden
  }
}

export function editDetail(patch: string, kind?: string) {
  if (!patch.includes('-----BEGIN ')) return safeText(patch)
  const redact = patchRedactor()
  return patch.split('\n').map(row => {
    if (kind === 'add' || kind === 'delete') return redact(' ', row)
    if (/^[+ -]/.test(row)) return row[0] + redact(row[0], row.slice(1))
    return safeText(row)
  }).join('\n')
}

function append(file: FileChange, patch: string, kind?: string) {
  const preview = file.preview
  const lines = preview.lines
  let before = 1, after = 1, next = 1
  let context: [number, string] | undefined
  let inHunk = false
  const raw = kind === 'add' || kind === 'delete'
  const redact = patchRedactor()
  const rows = patch.split(/\r?\n/)
  if (rows.at(-1) === '') rows.pop()
  for (const row of rows) {
    const hunk = !raw && /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      inHunk = true
      context = undefined
      continue
    }
    if (!raw && !inHunk) continue
    const sign = raw ? (kind === 'add' ? '+' : '-') : row[0]
    if (sign === '+') file.added++
    else if (sign === '-') file.removed++
    else if (sign !== ' ') continue
    // Count the complete patch even when the preview is capped.
    if (lines.length >= 400) {
      preview.truncated = true
      continue
    }
    const source = redact(sign, raw ? row : row.slice(1))
    const text = source.length > 2000 ? source.slice(0, 1999) + '…' : source
    const start = context?.[0] ?? after
    const number = sign === '-' ? before : after
    if (sign !== '+') before++
    if (sign !== '-') after++
    // Keep just one unchanged line on either side of an edit.
    if (sign === ' ' && (!lines.length || lines.at(-1)?.[0] === ' ')) {
      context = [number, text]
      continue
    }
    if (start > next) lines.push(['gap', start - next])
    if (context) lines.push([' ', ...context])
    context = undefined
    lines.push([sign, number, text])
    if (lines.length > 400) {
      lines.length = 400
      preview.truncated = true
    }
    next = after
  }
}

export function fileChanges(cwd: string, diff: string | undefined, edits: Iterable<Payload[]>): FileChange[] {
  const files = new Map<string, FileChange>()
  function file(path: string) {
    const name = isAbsolute(path) ? relative(cwd, path) : path.replace(/^\.\//, '')
    let entry = files.get(name)
    if (!entry) {
      entry = { path: name, added: 0, removed: 0, preview: { lines: [] } }
      files.set(name, entry)
    }
    return entry
  }
  // The latest turn diff already accounts for repeated edits and reversions.
  // An explicitly empty diff means the turn left no changes.
  if (diff !== undefined) {
    if (!diff.trim()) return []
    const sections = /^diff --git /m.test(diff) ? diff.split(/(?=^diff --git )/m) : diff.split(/(?=^--- .+\n\+\+\+ )/m)
    for (const section of sections) {
      const header = section.split(/^@@ /m, 1)[0]
      const names = /^--- (.+)\r?\n\+\+\+ (.+)/m.exec(header)
      const path = names ? (names[2] === '/dev/null' ? names[1] : names[2])
        : /^diff --git .+ ("?b\/.+)$/m.exec(header)?.[1]
      if (path) append(file(gitPath(path)), section)
    }
    if (files.size) return [...files.values()]
  }
  // Some sessions report only fileChange items. Adds/deletes contain raw text.
  for (const changes of edits) {
    for (const { path, kind, diff } of changes) {
      if (typeof path !== 'string' || typeof diff !== 'string') continue
      const moved = kind?.move_path
      append(file(typeof moved === 'string' && moved || path), diff, kind?.type)
    }
  }
  return [...files.values()]
}
