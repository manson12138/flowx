// An activity describes one patch. The reply's aggregate diff can include
// later edits to the same path, or omit it entirely after a revert.
function preview(patch, change) {
  const lines = []
  let before = 1, after = 1, next = 1, added = 0, removed = 0, truncated = false
  const raw = change === 'add' || change === 'delete'
  let inHunk = raw
  const rows = patch.split(/\r?\n/)
  if (rows.at(-1) === '') rows.pop()
  for (const line of rows) {
    const hunk = !raw && /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      inHunk = true
      if (after > next && lines.length < 400) lines.push(['gap', after - next])
      continue
    }
    if (!inHunk) continue
    const sign = raw ? (change === 'add' ? '+' : '-') : line[0]
    if (sign === '+') added++
    else if (sign === '-') removed++
    else if (sign !== ' ') continue
    if (lines.length >= 400) {
      truncated = true
      continue
    }
    const text = raw ? line : line.slice(1)
    lines.push([sign, sign === '-' ? before : after, text.length > 2000 ? text.slice(0, 1999) + '…' : text])
    if (sign !== '+') before++
    if (sign !== '-') after++
    next = after
  }
  return { added, removed, preview: { lines, truncated } }
}

const cache = new WeakMap()
export function editFiles(item) {
  if (cache.has(item)) return cache.get(item)
  const { action, detail = '' } = item
  const paths = action.path?.split('\n') ?? []
  let offset = 0
  const files = paths.map((source, i) => {
    const part = action.parts?.[i]
    const path = part?.path ?? source
    const change = part?.change ?? action.change
    let patch
    if (part) {
      patch = detail.slice(part.start, part.end)
    } else if (paths.length === 1) patch = detail
    else {
      // Multiple unified diffs in a single tool detail have path headers.
      const start = offset + source.length + 1
      const end = i + 1 < paths.length ? detail.indexOf('\n' + paths[i + 1] + '\n', start) : detail.length
      patch = detail.startsWith(source + '\n', offset) && end >= start ? detail.slice(start, end) : ''
      offset = end + 1
    }
    const diff = preview(patch, change)
    if (part?.truncated) {
      diff.added = part.added
      diff.removed = part.removed
      diff.preview.truncated = true
    }
    return { path, change, ...diff }
  })
  cache.set(item, files)
  return files
}
