import { createElement as h, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, button, Copy, Reveal, icon, PreviewContext, previewImage, previewImages } from './ui.js'

// Only simplify the shell wrapper for display. Approval always shows the original request.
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

// Historical snapshots only have text, status and output.
function activityType(item) {
  if (item.tool) return 'tool'
  return item.action?.type ?? (shell.test(item.text) ? 'command' : 'tool')
}

function summary(item, active, plain) {
  const { text, action } = item
  const type = activityType(item)
  const path = action?.path
  const target = action?.target
  if (plain && ['read', 'list', 'search', 'command'].includes(type)) return ['terminal', '', displayCommand(text)]
  if (plain && type === 'edit') return ['new', '编辑 ', text, true]
  switch (type) {
    case 'read': return ['book', active ? '正在读取 ' : '已读取 ', target || path, true]
    case 'list': return ['folder', (active ? '正在列出' : '已列出') + (path ? ' ' + path + ' 中的文件' : '文件')]
    case 'search': {
      const where = path && path !== '.' ? '在 ' + path + ' 中' : ''
      const what = target ? '对“' + target + '”进行搜索' : '搜索文件'
      return ['search', (active ? '正在' : '已') + where + what]
    }
    case 'command': return ['terminal', active ? '正在运行 ' : '已运行 ', displayCommand(text)]
    case 'web': return ['web', active ? '正在搜索网页 ' : '已搜索网页 ', text]
    case 'edit': return ['new', active ? '正在编辑 ' : '已编辑 ', text, true]
    case 'image': return ['image', active ? '正在查看图片 ' : '已查看图片 ', text]
    default: {
      const name = item.tool?.name ?? text
      if (name === 'cua_repl · js' || name === 'cua_repl · js_reset') {
        const fallback = name.endsWith('js_reset') ? '重置电脑操作环境' : '操作电脑'
        return ['laptop', text === name ? fallback : text]
      }
      return [text.startsWith('搜索 ') ? 'search' : 'tool', text, item.tool?.input && ' · ' + item.tool.input]
    }
  }
}

const counts = {
  command: n => '运行 ' + n + ' 条命令',
  read: n => '读取 ' + n + ' 个文件',
  search: n => '搜索 ' + n + ' 次',
  list: n => '列出文件 ' + n + ' 次',
  web: n => '搜索网页 ' + n + ' 次',
  edit: n => '编辑文件 ' + n + ' 次',
  image: n => '查看 ' + n + ' 张图片',
  tool: n => '调用 ' + n + ' 次工具',
}

function groupSummary(items, running) {
  const total = new Map()
  let failed = 0
  for (const item of items) {
    const type = activityType(item)
    const amount = type === 'read' ? item.action.path?.split('\n').length || 1 : 1
    total.set(type, (total.get(type) || 0) + amount)
    if (item.exitCode || ['failed', 'declined', 'stopped', 'interrupted'].includes(item.status)
        || (!running && item.status === 'inProgress')) failed++
  }
  const text = Array.from(total, ([type, n]) => counts[type](n)).join('、')
  return { text: '已' + text + (failed ? ' · ' + failed + ' 项未成功' : ''), failed }
}

export function ActivityGroup({ items, owner, pending, turn, history }) {
  const [open, toggle] = useState(false)
  const running = turn.status === 'running'
  const item = owner ?? items.at(-1)
  const active = !!owner && !pending
  const executing = active && item.status === 'inProgress'
  const { text: totals, failed } = groupSummary(items, running)
  const heading = items[0].activityLabel
  const settled = !failed && heading ? heading.past : totals
  const details = () => items.map(entry => h(Activity, { key: entry.id, item: entry, turn, running,
    waiting: running && pending?.itemId === entry.id }))
  if (history) return h('div', { className: 'ag-history-group' },
    heading && h('div', { className: 'ag-group-label' }, settled), details())
  const [glyph, label, target] = summary(item, executing, false)
  let text
  if (!owner) text = settled
  else if (pending) text = pending.questions ? '等待你的回答' : '等待批准'
  else if (failed && !executing) text = totals
  else if (turn.activityTitle || heading) text = turn.activityTitle || heading.summary
  else if (!executing) text = totals
  else if (glyph === 'terminal') text = '正在运行命令'
  else text = label + (target || '')
  return h('div', { className: 'ag-activity-group' },
    button(text, () => toggle(!open), [
      icon(glyph, 16),
      h('span', { className: 'ag-group-label' + (active && (!open || !executing) ? ' ag-shimmer' : ''),
        role: owner ? 'status' : undefined }, text),
      icon('down', 13),
    ], { className: 'ag-group-toggle', 'aria-expanded': open, title: !executing && !pending ? totals : text }),
    h(Reveal, { open }, () => h('div', { className: 'ag-process' }, details())))
}

function Output({ text }) {
  const output = useRef(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (follow.current) output.current.scrollTop = output.current.scrollHeight
  }, [text])
  return h('div', { className: 'ag-output' },
    h('pre', { ref: output, onScroll: e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
    } }, text),
    h(Copy, { text, label: '复制输出' }))
}

function pretty(text) {
  if (text?.startsWith('{') || text?.startsWith('[')) {
    try { return JSON.stringify(JSON.parse(text), null, 2) } catch { /* Plain text. */ }
  }
  return text
}

function ToolBlock({ label, text, children }) {
  if (text == null && !children) return null
  return h('section', { className: 'ag-tool-block' },
    h('header', null, label, text != null && h(Copy, { text, label: '复制' + label })),
    children,
    text != null && h('pre', { tabIndex: 0, 'aria-label': label }, text || '（空字符串）'))
}

function ToolPayload({ chat, turn, item, version, error }) {
  const Preview = useContext(PreviewContext)
  const [loaded, setLoaded] = useState(null)
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    fail(false)
    api('/chats/' + encodeURIComponent(chat) + '/tool-details', { turn, item }).then(data => {
      if (live) setLoaded({ version, args: pretty(data.arguments), result: pretty(data.result),
        images: previewImages(chat, 'tool-image', { turn, item }, '工具截图', data.imageCount), omitted: data.omittedImages })
    }).catch(() => { if (live) fail(true) })
    return () => { live = false }
  }, [chat, turn, item, version, attempt])

  // Keep the argument block (including its scroll position) while the result arrives.
  return h('div', { className: 'ag-tool-payload' },
    h(ToolBlock, { label: '调用参数', text: loaded?.args }),
    h(ToolBlock, { label: '返回结果', text: loaded?.result ?? (failed || loaded?.version === version ? error : undefined) },
      !!(loaded?.images.length || loaded?.omitted) && h('div', { className: 'ag-tool-images' },
        !!loaded.images.length && (Preview ? h(Preview, { images: loaded.images }) : '启用「媒体预览」插件可查看图片'),
        !!loaded.omitted && h('div', null, loaded.omitted + ' 张图片未保存'))),
    failed ? h('div', { role: 'alert' }, '无法加载工具详情', button('重试', () => retry(attempt + 1)))
      : loaded?.version !== version && h('div', { role: 'status' }, '正在加载工具详情…'))
}

function ToolDetails({ item }) {
  const { tool, text } = item
  const name = tool?.name ?? text
  const fields = [
    ['工具', name],
    ['操作', text !== name && text],
    ['目标', tool?.input],
    ['结果', !tool?.detailsVersion && tool?.result],
    ['调用 ID', item.id],
  ]
  return h('dl', { className: 'ag-tool-details' }, fields.flatMap(([key, value]) =>
    value ? [h('dt', { key }, key), h('dd', { key: key + '-value' }, value)] : []))
}

export function ImageGroup({ items, turn, owner, history, closing }) {
  const Preview = useContext(PreviewContext)
  const [collapsed, collapse] = useState(false)
  const [missing, markMissing] = useState(null)
  const follow = useRef(true)
  const last = items.at(-1).id
  const unavailable = missing === last
  const open = !collapsed && !unavailable
  const label = '已查看 ' + items.length + ' 张图像'
  const paths = items.map(item => item.text).join('\n')
  function toggle() {
    follow.current = true
    markMissing(null)
    collapse(open)
  }
  function loaded(event) {
    const strip = event.currentTarget
    if (owner && follow.current && strip.contains(event.target)) {
      strip.scrollLeft = strip.scrollWidth
    }
  }
  function track(event) {
    const strip = event.currentTarget
    follow.current = strip.scrollWidth - strip.clientWidth - strip.scrollLeft <= 1
  }
  // Keep only the empty track while folding. Unmount the entire preview,
  // including any in-flight reads and the dialog, at the start of the fold.
  return h('div', { className: (history ? 'ag-history-group' : 'ag-activity-group') + ' ag-viewed' },
    button(label, toggle, [
      icon('image', 16),
      h('span', { className: 'ag-group-label' + (owner ? ' ag-shimmer' : ''), role: owner ? 'status' : undefined }, label),
      !unavailable && icon('down', 13),
    ], { className: 'ag-group-toggle', 'aria-expanded': open, title: unavailable ? '无法预览，点击重试\n' + paths : paths }),
    h('div', { className: 'ag-reveal' + (open ? ' expanded' : ''), inert: !open },
      h('div', null, Preview ? h('div', { className: 'ag-viewed-strip', onLoad: loaded, onScroll: track,
        onFocus: () => { follow.current = false }, onBlur: track,
      }, open && !closing && h(Preview, {
        images: items.map(({ id, text }, index) => ({
          ...previewImage(turn.chat, 'viewed-image', { turn: turn.id, item: id }, '已查看的图像 ' + (index + 1)),
          key: JSON.stringify([turn.chat, turn.id, id, text]),
        })),
        onUnavailable: () => markMissing(last),
      })) : h('small', null, '启用「媒体预览」插件可查看图片'))))
}

function Panel({ item, turn, command, status }) {
  const [full, expand] = useState(false)
  const ms = item.tool?.durationMs
  return h('div', { className: 'ag-panel' },
    activityType(item) === 'tool' && h(ToolDetails, { item }),
    !command && item.action && !item.detail && h('header', null, item.text),
    command && h('header', null, 'Shell'),
    command && h('div', { className: 'ag-command' },
      button(full ? '收起命令' : '展开命令', () => expand(!full),
        h(Reveal, { open: full, inline: true, preview: true }, shown =>
          h('span', { className: shown ? undefined : 'ag-clamped' }, h('span', { className: 'ag-prompt' }, '$ '), command)),
        { 'aria-expanded': full }),
      h(Copy, { text: command, label: '复制命令' })),
    item.tool?.detailsVersion
      ? h(ToolPayload, { chat: turn.chat, turn: turn.id, item: item.id, version: item.tool.detailsVersion, error: item.detail })
      : item.detail && h(Output, { text: item.detail }),
    h('footer', null, ms != null && (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s'),
      status === '成功' && icon('check', 13), status))
}

function Activity({ item, turn, running, waiting }) {
  const [open, toggle] = useState(false)
  const active = running && !waiting && item.status === 'inProgress'
  const status = waiting ? '等待批准' : active ? '正在运行' : item.status === 'declined' ? '已拒绝'
    : ['stopped', 'interrupted', 'inProgress'].includes(item.status) ? '已停止'
    : item.exitCode ? '退出代码 ' + item.exitCode : item.status === 'failed' ? '失败' : '成功'
  const showStatus = !active && status !== '成功'
  const [glyph, label, target, file] = summary(item, active, showStatus)
  const command = ['read', 'list', 'search', 'command'].includes(item.action?.type) || glyph === 'terminal'
    ? displayCommand(item.text) : null
  const row = [
    icon(glyph, 16),
    h('span', { className: 'ag-summary' + (active ? ' ag-shimmer' : '') }, label,
      target && h('span', { className: file ? 'ag-file' : undefined }, target)),
    showStatus && h('span', { className: 'ag-result' }, status),
    h('span', { className: 'ag-chevron' }, icon('down', 14)),
  ]
  const className = 'ag-activity-row' + (active ? ' active' : '')
  const title = label + (target || '')
  return h('div', { className: 'ag-activity' },
    button(title + (showStatus ? ' · ' + status : ''), () => toggle(!open), row,
      { className, 'aria-expanded': open, title: item.action?.path || command || title }),
    h(Reveal, { open }, h(Panel, { item, turn, command, status })))
}
