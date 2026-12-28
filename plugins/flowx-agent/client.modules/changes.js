import { createElement as h, memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { api, icon, Reveal } from './ui.js'
import { codeTokens } from './markdown.js'

function stats({ added, removed }) {
  return h('span', { className: 'ag-change-stats' },
    h('span', null, '+' + added), h('span', null, '-' + removed))
}

// Highlight the changed part of a replacement without losing the syntax spans.
function sourceLine(text, language, other) {
  let start = 0, end = 0, offset = 0
  if (other != null) {
    while (start < text.length && text[start] === other[start]) start++
    let suffix = 0
    while (suffix < Math.min(text.length, other.length) - start && text.at(-1 - suffix) === other.at(-1 - suffix)) suffix++
    end = text.length - suffix
    // Keep surrogate pairs together when two emoji share one code unit.
    if (start > 0 && /[\uD800-\uDBFF]/.test(text[start - 1])) start--
    if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end++
  }
  function spans(nodes) {
    return nodes.map((node, key) => {
      if (node.type !== 'text') return h('span', { key, className: node.properties.className.join(' ') }, spans(node.children))
      const from = Math.max(0, start - offset)
      const to = end - offset
      offset += node.value.length
      if (to <= from || from >= node.value.length) return node.value
      return [node.value.slice(0, from), h('mark', { key }, node.value.slice(from, to)), node.value.slice(to)]
    })
  }
  return spans(codeTokens(text, language))
}

const Diff = memo(function Diff({ preview, path }) {
  const language = path.split('.').at(-1)
  const { lines, truncated } = preview
  if (!lines.length) return h('div', { className: 'ag-diff-note' }, '没有可预览的文本差异')
  return h('div', { className: 'ag-diff-body', tabIndex: 0, 'aria-label': '文件差异' },
    lines.map(([sign, number, text], key) => {
      if (sign === 'gap') return h('div', { key, className: 'ag-diff-gap' }, number + ' 行未更改')
      const other = sign === '-' && lines[key + 1]?.[0] === '+' ? lines[key + 1][2]
        : sign === '+' && lines[key - 1]?.[0] === '-' ? lines[key - 1][2] : null
      return h('div', { key, className: 'ag-diff-line', 'data-sign': sign },
        h('span', { className: 'ag-diff-num', 'aria-hidden': true }, number),
        h('code', null, sourceLine(text, language, other)))
    }),
    truncated && h('div', { className: 'ag-diff-note' }, '仅显示部分差异'))
})

function Preview({ id, file, chat, turn, index, close }) {
  const ref = useRef(null)
  const [preview, set] = useState(null)
  useEffect(() => {
    let live = true
    api('/chats/' + encodeURIComponent(chat) + '/file-preview', { turn, index })
      .then(data => { if (live) set(data) }, () => { if (live) set(false) })
    return () => { live = false }
  }, [chat, turn, index])
  useLayoutEffect(() => {
    const panel = ref.current
    const row = panel.previousElementSibling
    const list = row.closest('.ag-messages')
    // WebKit 17 supports top-layer popovers but lacks CSS anchor positioning.
    const rect = row.getBoundingClientRect()
    const above = rect.top - 8
    const below = window.innerHeight - rect.bottom - 8
    const up = above >= Math.min(280, below)
    const width = Math.min(640, rect.width * .9)
    Object.assign(panel.style, {
      width: width + 'px', left: rect.left + (rect.width - width) / 2 + 'px',
      maxHeight: Math.min(320, up ? above : below) + 'px',
      [up ? 'bottom' : 'top']: (up ? window.innerHeight - rect.top : rect.bottom) + 'px',
    })
    panel.showPopover?.()
    function dismiss(e) {
      if (e.key === 'Escape' || (e.type === 'pointerdown' && !panel.parentNode.contains(e.target))) {
        if (e.key === 'Escape' && panel.contains(document.activeElement)) row.focus({ preventScroll: true })
        close()
      }
    }
    document.addEventListener('keydown', dismiss)
    document.addEventListener('pointerdown', dismiss, true)
    list.addEventListener('scroll', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('keydown', dismiss)
      document.removeEventListener('pointerdown', dismiss, true)
      list.removeEventListener('scroll', close)
      window.removeEventListener('resize', close)
    }
  }, [])
  return h('div', { id, ref, popover: 'manual', className: 'ag-diff', role: 'region', 'aria-label': file.path },
    h('div', { className: 'ag-diff-head' }, h('span', null, file.path), stats(file)),
    preview ? h(Diff, { preview, path: file.path })
      : h('div', { className: 'ag-diff-note' }, preview === false ? '无法加载文件差异' : '正在加载…'))
}

export function FileChanges({ turn: { id: turn, chat, changes } }) {
  const [expanded, expand] = useState(false)
  const [active, show] = useState(null)
  const id = useId()
  const timer = useRef()
  const cancel = () => clearTimeout(timer.current)
  useEffect(() => cancel, [])
  function open(index, delay = 0) {
    cancel()
    if (delay) timer.current = setTimeout(() => show(index), delay)
    else show(index)
  }
  const total = { added: 0, removed: 0 }
  for (const file of changes) {
    total.added += file.added
    total.removed += file.removed
  }
  function row(file, index) {
    const split = file.path.lastIndexOf('/') + 1
    const selected = active === index
    return h('div', { key: index,
      onPointerEnter: e => { if (e.pointerType !== 'touch') open(index, active == null ? 200 : 0) },
      onPointerLeave: e => { if (e.pointerType !== 'touch') open(null, 120) },
      onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) open(null) },
    },
      h('button', { className: 'ag-change-row', type: 'button', 'aria-expanded': selected,
        'aria-controls': selected ? id : undefined,
        onFocus: e => { if (e.target.matches(':focus-visible')) open(index) },
        onClick: () => open(index),
      }, h('span', { className: 'ag-change-path' },
        h('span', null, file.path.slice(0, split)), h('span', null, file.path.slice(split))), stats(file)),
      selected && h(Preview, { id, file, chat, turn, index, close: () => open(null) }))
  }
  return h('div', { className: 'ag-changes' },
    h('div', { className: 'ag-changes-head' }, icon('changes', 22),
      h('div', null, '已编辑 ' + changes.length + ' 个文件', stats(total))),
    changes.slice(0, 3).map(row),
    changes.length > 3 && h(Reveal, { open: expanded }, () => changes.slice(3).map((file, i) => row(file, i + 3))),
    changes.length > 3 && h('button', { type: 'button', className: 'ag-change-more',
      'aria-expanded': expanded, onClick: () => expand(!expanded) },
      expanded ? '收起' : '再显示 ' + (changes.length - 3) + ' 个文件', icon('right', 14)))
}
