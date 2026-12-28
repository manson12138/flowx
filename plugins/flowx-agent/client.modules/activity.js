import { createElement as h, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, button, Copy, Reveal, icon, PreviewContext, previewImage, previewImages } from './ui.js'
import { activityRuns, describeActivity, groupSummary } from './activity-summary.js'

export function ActivityGroup({ items, owner, pending, turn, history }) {
  const [open, toggle] = useState(!!history)
  const running = turn.status === 'running'
  const rows = items.map(item => describeActivity(item, running, running && pending?.itemId === item.id))
  const current = owner && rows.find(row => row.item === owner)
  const active = !!owner && !pending
  const executing = active && current.active
  const { glyph, text: totals, failed } = groupSummary(rows)
  const heading = items[0].activityLabel
  const description = [failed && heading?.summary, totals, failed && failed + ' 项未成功'].filter(Boolean).join(' · ')
  let text
  if (!current) text = !failed && heading ? heading.past : totals
  else if (pending) text = pending.questions ? '等待你的回答' : '等待批准'
  else if (failed && !executing) text = totals
  else if (turn.activityTitle || heading) text = turn.activityTitle || heading.summary
  else if (!executing) text = totals
  else if (current.glyph === 'terminal') text = '正在运行命令'
  else text = current.label + (current.target || '')
  return h('div', { className: history ? 'ag-history-group' : 'ag-activity-group' },
    button(text, () => toggle(!open), [
      icon(executing ? current.glyph : glyph, 16),
      h('span', { className: 'ag-group-label' + (active && (!open || !executing) ? ' ag-shimmer' : ''),
        role: owner ? 'status' : undefined }, text),
      icon('down', 13),
    ], { className: 'ag-group-toggle', 'aria-expanded': open, title: executing || pending ? text : description }),
    h(Reveal, { open }, () => h(ActivityList, { rows, turn })))
}

function ActivityList({ rows, turn }) {
  // Keep an inspected call separate until this list closes, even if the next
  // completion would otherwise merge it and unmount its focused controls.
  const [separate, setSeparate] = useState(() => new Set())
  function inspect(id) {
    setSeparate(previous => new Set(previous).add(id))
  }
  return h('div', { className: 'ag-activity-list' }, activityRuns(rows, separate).map(run =>
    h(Activity, { key: run.rows[0].item.id, rows: run.rows, turn, inspect })))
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

function Panel({ row: { item, type, command, status }, turn }) {
  const [full, expand] = useState(false)
  const ms = item.tool?.durationMs
  return h('div', { className: 'ag-panel' },
    type === 'tool' && h(ToolDetails, { item }),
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

function Activity({ rows, turn, inspect, index }) {
  const [open, toggle] = useState(false)
  const { item, glyph, label, target, file, active, status, failed, waiting, inlineStatus, source, command } = rows[0]
  const repeated = rows.length > 1
  const suffix = repeated ? ' · ' + rows.length + ' 次调用' : ''
  const title = index == null ? label + (target || '') + suffix : '第 ' + (index + 1) + ' 次调用'
  const detail = index == null ? target : ' · ' + (item.tool.input || item.text)
  const showStatus = failed || waiting
  const row = [
    icon(glyph, 16),
    h('span', { className: 'ag-summary' + (active ? ' ag-shimmer' : '') }, index == null ? label : title,
      detail && h('span', { className: file ? 'ag-file' : undefined }, detail)),
    repeated && h('span', { className: 'ag-count' }, suffix),
    showStatus && !inlineStatus && h('span', { className: 'ag-result' }, status),
    h('span', { className: 'ag-chevron' }, icon('down', 14)),
  ]
  const className = 'ag-activity-row' + (active ? ' active' : '')
  function click() {
    if (inspect && source && !open && !repeated && turn.status === 'running') inspect(item.id)
    toggle(!open)
  }
  const name = title + (index == null ? '' : detail) + (showStatus ? ' · ' + status : '')
  return h('div', { className: 'ag-activity' },
    button(name, click, row, { className, 'aria-expanded': open,
      title: repeated ? title : source ? [item.text, item.tool.input].filter(Boolean).join(' · ') : command || item.action?.path || name }),
    h(Reveal, { open }, () => repeated
      ? h('div', { className: 'ag-activity-list' }, rows.map((row, index) =>
          h(Activity, { key: row.item.id, rows: [row], turn, index })))
      : h(Panel, { row: rows[0], turn })))
}
