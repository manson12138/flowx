// Project the stored activity once for both the group header and its rows.
// The original command, approval request and individual call IDs stay intact.
const shell = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-(?:lc|c)\s+([\s\S]+)$/
function displayCommand(text) {
  const body = shell.exec(text)?.[1]
  if (!body) return text
  if (body.startsWith("'") && body.endsWith("'")) return body.slice(1, -1).replaceAll("'\\''", "'")
  if (body.startsWith('"') && body.endsWith('"')) {
    try { return JSON.parse(body) } catch { return body.slice(1, -1) }
  }
  return body
}

// A conditional chain can skip some of the reported reads. Keep it as a
// single shell operation when it has alternatives, fails or mixes sequences.
function conditionalCommand(command) {
  if (!/&&|\|\|/.test(command)) return false
  const operators = command.trim().replace(/'[^']*'|"(?:\\.|[^"\\])*"|\\./gu, '_').replace(/&&\s+/g, '&& ')
  return operators.includes('||') || (operators.includes('&&') && /[;\n]./s.test(operators))
}

const runtime = {
  flowx_read: 'Flowx read',
  flowx_call: 'Flowx call',
  flowx_search: 'Flowx search',
}

function toolSummary({ tool, text }) {
  const name = tool?.name ?? text
  if (name === 'cua_repl · js' || name === 'cua_repl · js_reset') {
    const fallback = name.endsWith('js_reset') ? '重置电脑操作环境' : '操作电脑'
    return { glyph: 'laptop', label: text === name ? fallback : text }
  }
  const [server, method] = tool?.name.split(' · ') ?? []
  if (server === 'flowx_runtime' && Object.hasOwn(runtime, method)) {
    return { glyph: 'integration', label: runtime[method], source: tool.integration || 'Flowx Runtime' }
  }
  if (tool?.integration) return { glyph: 'integration', label: text, source: tool.integration }
  return { glyph: text.startsWith('搜索 ') ? 'search' : 'tool', label: text, target: tool?.input && ' · ' + tool.input }
}

function summary(item, type, active, failed, command) {
  const { text, action } = item
  const { path, target } = action ?? {}
  switch (type) {
    case 'read': return { glyph: 'book', label: active ? '正在读取 ' : '已读取 ', target: target || path, file: true }
    case 'list': return { glyph: 'folder', label: (active ? '正在列出' : '已列出') + (path ? ' ' + path + ' 中的文件' : '文件') }
    case 'search': {
      const where = path && path !== '.' ? '在 ' + path + ' 中' : ''
      const what = target ? '对“' + target + '”进行搜索' : '搜索文件'
      return { glyph: 'search', label: (active ? '正在' : '已') + where + what }
    }
    case 'command': {
      if (item.status === 'declined') return { glyph: 'terminal', label: '已拒绝执行 ' + text, inlineStatus: true }
      if (item.status === 'failed' || item.exitCode) {
        return { glyph: 'terminal', label: '命令执行失败（' + text + '）', inlineStatus: true }
      }
      return { glyph: 'terminal', label: failed ? '' : active ? '正在运行 ' : '已运行 ', target: command }
    }
    case 'web': return { glyph: 'web', label: active ? '正在搜索网页 ' : '已搜索网页 ', target: text }
    case 'edit': return { glyph: 'new', label: failed ? '编辑 ' : active ? '正在编辑 ' : '已编辑 ', target: text, file: true }
    case 'image': return { glyph: 'image', label: active ? '正在查看图片 ' : '已查看图片 ', target: text }
    default: return toolSummary(item)
  }
}

export function describeActivity(item, running, waiting) {
  const active = running && !waiting && item.status === 'inProgress'
  const status = waiting ? '等待批准' : active ? '正在运行' : item.status === 'declined' ? '已拒绝'
    : ['stopped', 'interrupted', 'inProgress'].includes(item.status) ? '已停止'
    : item.exitCode ? '退出代码 ' + item.exitCode : item.status === 'failed' ? '失败' : '成功'
  const failed = !active && !waiting && status !== '成功'
  let type = item.tool ? 'tool' : item.action?.type ?? (shell.test(item.text) ? 'command' : 'tool')
  let command
  if (['read', 'list', 'search', 'command'].includes(type)) {
    command = displayCommand(item.text)
    if (failed || waiting || (type !== 'command' && conditionalCommand(command))) {
      type = 'command'
      command = item.text
    }
  }
  return { item, type, command, active, status, failed, waiting, ...summary(item, type, active, failed, command) }
}

const counts = {
  tool: n => n === 1 ? '已调用一个工具' : '已进行 ' + n + ' 次工具调用',
  edit: n => '已编辑' + (n === 1 ? '一个' : n + ' 个') + '文件',
  read: n => '已读取' + (n === 1 ? '一个' : n + ' 个') + '文件',
  search: n => '已搜索文件 ' + n + ' 次',
  list: n => '已列出文件 ' + n + ' 次',
  command: n => '已运行' + (n === 1 ? '一条' : n + ' 条') + '命令',
  web: n => n === 1 ? '已搜索网页' : '已搜索网页 ' + n + ' 次',
  image: n => '已查看 ' + n + ' 张图片',
}

export function groupSummary(rows) {
  const sources = new Set()
  const files = new Set()
  const totals = new Map()
  let failed = 0
  for (const row of rows) {
    const { type, item, source } = row
    if (row.failed) failed++
    if (source) {
      sources.add(source)
      continue
    }
    if (type === 'read') {
      for (const path of item.action.path?.split('\n') ?? [item.action.target || item.id]) files.add(path)
    }
    if (!totals.has(type)) totals.set(type, { count: 0, glyph: row.glyph })
    totals.get(type).count++
  }
  const parts = []
  if (sources.size) {
    parts.push('已使用 ' + new Intl.ListFormat('zh-CN').format(sources) + ' 集成')
  }
  let glyph = sources.size ? 'integration' : undefined
  for (const [type, format] of Object.entries(counts)) {
    const total = totals.get(type)
    if (!total) continue
    glyph ??= total.glyph
    parts.push(format(type === 'read' ? files.size : total.count))
  }
  return { glyph, text: parts.join(''), failed }
}

// Only neighboring, successful calls with the same identity and visible label
// can share a row. A call being inspected must keep its panel mounted.
export function activityRuns(rows, separate) {
  const runs = []
  for (const row of rows) {
    const last = runs.at(-1)
    const key = row.source && row.item.status === 'completed' && !row.failed && !row.waiting && !separate.has(row.item.id)
      ? JSON.stringify([row.item.tool.name, row.source, row.label]) : null
    if (key && last?.key === key) last.rows.push(row)
    else runs.push({ key, rows: [row] })
  }
  return runs
}
