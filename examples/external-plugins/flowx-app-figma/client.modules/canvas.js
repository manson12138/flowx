import { createElement as h, useEffect, useRef, useState } from 'react'
import { nodeUrl, selection } from './design.js'

// 框选按父子关系保留最外层。点选取最上面的可见图层，Shift 切换一项。
export function hit(layers, start, end, drag) {
  const left = Math.min(start.x, end.x), top = Math.min(start.y, end.y)
  const right = Math.max(start.x, end.x), bottom = Math.max(start.y, end.y)
  if (!drag) {
    const row = layers.findLast(item => item.x <= left && item.y <= top &&
      item.x + item.w >= left && item.y + item.h >= top)
    return row ? [row.id] : []
  }
  const covered = new Set(), result = []
  for (const row of layers) {
    if (covered.has(row.parent)) covered.add(row.id)
    else if (row.parent && row.x >= left && row.y >= top && row.x + row.w <= right && row.y + row.h <= bottom) {
      covered.add(row.id)
      result.push(row.id)
    }
  }
  return result
}

function point(event) {
  const box = event.currentTarget.getBoundingClientRect()
  const clamp = n => Math.max(0, Math.min(1, n))
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }
}

function rect(row) {
  return { left: row.x * 100 + '%', top: row.y * 100 + '%', width: row.w * 100 + '%', height: row.h * 100 + '%' }
}

// 文件菜单保留网页原来的操作，在其下方增加下载项。未检测到菜单时定位到右键坐标。
export function Canvas({ view, change, send, download, busy, waiting, login = false, inspect = false }) {
  const surface = useRef()
  const pointer = useRef()
  const space = useRef(false)
  const previousClick = useRef()
  const dispatch = useRef(send)
  const [box, setBox] = useState()
  const [menu, showMenu] = useState()
  const ids = new Set(view.urls.map(url => selection(url).nodeId))
  const native = Boolean(view.layers)
  const select = values => change({ ...view, urls: values.map(id => nodeUrl(view.source, id)) })
  const count = view.expected ?? view.urls.length
  const label = count ? '下载选区 · ' + count : '请先选择图层'
  function dismiss() {
    if (menu && !native) send({ type:'key', key:'Escape' })
    showMenu(null)
  }
  // 手势中每帧都会触发渲染。更新回调时不反复解绑滚轮，也不丢失失焦时的收尾事件。
  useEffect(() => { dispatch.current = send }, [send])
  // React 的委托滚轮监听可能是被动的。只在交互画面内接管滚动，避免外层面板一起移动。
  useEffect(() => {
    const element = surface.current
    if (native || busy || !element) return
    function wheel(event) {
      event.preventDefault()
      if (pointer.current?.drag) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
      dispatch.current({ type:'wheel', ...point(event), dx:event.deltaX * unit, dy:event.deltaY * unit,
        zoom:event.ctrlKey || event.metaKey })
    }
    function blur() {
      space.current = false
      cancel()
    }
    element.addEventListener('wheel', wheel, { passive:false })
    window.addEventListener('blur', blur)
    return () => {
      element.removeEventListener('wheel', wheel)
      window.removeEventListener('blur', blur)
    }
  }, [native, busy])
  function begin(event) {
    showMenu(null)
    if (busy || pointer.current || (event.button !== 0 && (event.button !== 1 || native || login))) return
    event.currentTarget.focus({ preventScroll: true })
    if (login) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const start = point(event)
    pointer.current = { start, last:start, id:event.pointerId, shift:event.shiftKey,
      hand:!native && (event.button === 1 || space.current) }
  }
  // 空格或中键平移只发送滚动，不向可编辑文件发送图层拖动。项目列表也可以直接拖动滚动。
  function move(event) {
    const state = pointer.current
    if (!state || state.id !== event.pointerId) return
    const { start, last } = state
    const end = point(event)
    if (last.x === end.x && last.y === end.y) return
    if (!state.drag && Math.hypot(start.x - end.x, start.y - end.y) <= 0.005) return
    if (native) {
      setBox({ x:Math.min(start.x, end.x), y:Math.min(start.y, end.y),
        w:Math.abs(start.x - end.x), h:Math.abs(start.y - end.y) })
    } else if (state.hand || view.files) {
      state.hand = true
      send({ type:'wheel', pan:true, ...start, dx:last.x - end.x, dy:last.y - end.y })
    } else {
      send({ type:'drag', phase:state.drag ? 'move' : 'start', ...start, endX:end.x, endY:end.y, shift:state.shift })
    }
    state.drag = true
    state.last = end
  }
  function cancel(event) {
    const state = pointer.current
    if (!state || (event && event.pointerId !== state.id)) return
    pointer.current = null
    setBox(null)
    if (state.drag && !state.hand && !native) dispatch.current({ type:'drag', phase:'cancel' })
  }
  function finish(event) {
    const state = pointer.current
    if (!state || state.id !== event.pointerId) return
    move(event)
    const { start, drag, hand } = state
    pointer.current = null
    setBox(null)
    const end = point(event)
    if (hand) { previousClick.current = null; return }
    if (native) {
      const next = hit(view.layers, start, end, drag)
      if (!event.shiftKey) return select(next)
      for (const id of next) ids.has(id) ? ids.delete(id) : ids.add(id)
      return select([...ids])
    }
    const previous = previousClick.current
    const double = view.files && !drag && previous?.files && event.timeStamp - previous.time < 500 &&
      Math.hypot(start.x - previous.x, start.y - previous.y) < 0.012
    previousClick.current = double || drag ? null : { ...start, files: view.files, time: event.timeStamp }
    if (drag) send({ type:'drag', phase:'end', endX:end.x, endY:end.y })
    else send({ type:'click', double:Boolean(double), ...start, shift:event.shiftKey })
  }
  function key(event) {
    if (event.key === 'Escape' && pointer.current) { cancel(); return }
    if (event.key === 'Escape' && menu) { dismiss(); return }
    if (native || busy || event.metaKey || event.ctrlKey || event.altKey || event.key === 'Tab' && !view.loggedOut) return
    if (event.key === ' ' && !login && !view.files) {
      event.preventDefault()
      event.stopPropagation()
      space.current = true
      return
    }
    if (Array.from(event.key).length === 1 || ['Enter','Backspace','Escape','Tab','ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Delete'].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      send({ type:'key', key:event.key })
    }
  }
  return h('div', { className:'fg-stage' },
    h('div', { ref:surface, className:'fg-surface', tabIndex:0, role:'application', 'aria-label':login ? 'Figma 登录' : view.files ? 'Figma 文件和项目' : 'Figma 交互画布',
      onPointerDown:begin, onPointerUp:finish, onPointerMove:move, onKeyDown:key,
      // WebKit 会把双击画面解释为选中整张图片。只取消本地默认行为，保留指针事件和菜单点击。
      onMouseDown(event) {
        if ((event.button === 0 || event.button === 1) && !event.target.closest('.fg-menu')) event.preventDefault()
      },
      onDoubleClick(event) { event.preventDefault(); event.stopPropagation() },
      onDragStart(event) { event.preventDefault() },
      // 登录页不做画布拖动判断，按浏览器的真实 click 处理，轻微移动也能点中。
      onClick:login ? event => {
        event.currentTarget.focus({ preventScroll:true })
        send({ type:'click', ...point(event) })
      } : undefined,
      onPaste(event) {
        if (native || busy) return
        event.preventDefault()
        const text = event.clipboardData.getData('text/plain')
        if (text) send({ type:'paste', text })
      },
      onPointerCancel:cancel, onLostPointerCapture:cancel,
      onKeyUp(event) { if (event.key === ' ') space.current = false },
      onBlur(event) {
        space.current = false
        cancel()
        if (!event.currentTarget.contains(event.relatedTarget)) dismiss()
      },
      onContextMenu(event) {
        event.preventDefault()
        event.stopPropagation()
        if (login || view.files || busy || inspect) return
        const area = event.currentTarget.getBoundingClientRect()
        event.currentTarget.focus({ preventScroll:true })
        if (!native) send({ type:'context', ...point(event) })
        showMenu({ width:area.width, height:area.height, limit:Math.max(0, area.width-176), left: Math.max(0, Math.min(area.width - 176, event.clientX - area.left)),
          top: Math.max(0, Math.min(area.height - 66, event.clientY - area.top)) })
      } },
      h('img', { src: 'data:image/' + (native ? 'png' : 'jpeg') + ';base64,' + view.image, alt:login ? 'Figma 登录页' : view.files ? 'Figma 项目页' : 'Figma 画布', draggable:false }),
      login && view.controls?.map((item, index) => h('span', {
        key:index, 'aria-hidden':true, className:'fg-control' + (item.field ? ' fg-field' : '') + (item.active ? ' fg-focus' : ''),
        style:rect(item),
      })),
      native && view.layers.filter(layer => ids.has(layer.id)).map(layer =>
        h('span', { key:layer.id, className:'fg-border', style:rect(layer) })),
      box && h('span', { className:'fg-border fg-drag', style:rect(box) }),
      menu && h('div', { className:'fg-menu', style:view.menu ? {
        left: Math.min(menu.limit, Math.max(0, view.menu.x * menu.width)),
        top: view.menu.bottom * menu.height + 50 <= menu.height ? view.menu.bottom * menu.height :
          Math.max(0, view.menu.y * menu.height - 48), minWidth: view.menu.w * menu.width,
      } : {left:menu.left, top:menu.top}, role:'menu', onPointerDown:e => e.stopPropagation(),
        onPointerUp:e => e.stopPropagation(), onKeyDown:e => {
          e.stopPropagation()
          if (e.key === 'Escape') dismiss()
        } },
        h('button', { role:'menuitem', disabled:busy || waiting || !count,
          onClick() { dismiss(); download(view.urls) } }, waiting ? '正在读取选区…' : label))),
    native && h('select', { 'aria-label':'精确选择图层', value: ids.size === 1 ? [...ids][0] : '',
      onChange:e => select([e.target.value]), disabled:busy },
      h('option', { disabled:true, value:'' }, inspect ? '选择图层' : label),
      view.layers.map(layer => h('option', { value:layer.id, key:layer.id }, layer.name + ' · ' + layer.id))))
}
