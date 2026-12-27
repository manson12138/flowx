// Package rows have two single-line labels. Keep the entire scroll range, but
// only create controls near the viewport. First/last and focused rows let Tab
// enter either end of an off-screen group without losing the current focus.
const height = 60
const overscan = 8

export function windowRows(list, groups, create, signal) {
  const rows = new Map()
  let frame, active
  list.style.setProperty('--pv-row-height', height + 'px')

  function setItems(group, items) {
    group.matches = items
    group.items.style.height = items.length * height + 'px'
  }

  function render() {
    const viewport = list.getBoundingClientRect()
    const wanted = new Set()
    const ranges = []
    const focused = document.activeElement
    // Finish all geometry reads before inserting or removing any controls.
    for (const group of groups.values()) {
      const { matches, items } = group
      const count = matches.length
      if (!count) continue
      let start = 0, end = count
      if (count > 80) {
        const top = items.getBoundingClientRect().top
        start = Math.max(0, Math.floor((viewport.top - top) / height) - overscan)
        end = Math.min(count, Math.ceil((viewport.bottom - top) / height) + overscan)
      }
      const indices = new Set([0, count - 1])
      for (let i = start; i < end; i++) indices.add(i)
      if (count > 80 && items.contains(focused)) {
        const id = focused.dataset.package
        const index = matches[Number(focused.dataset.index)]?.id === id
          ? Number(focused.dataset.index) : matches.findIndex(i => i.id === id)
        if (index >= 0) {
          for (let i = Math.max(0, index - 1); i <= Math.min(count - 1, index + 1); i++) indices.add(i)
        }
      }
      for (const i of indices) wanted.add(matches[i].id)
      ranges.push({ group, indices: [...indices].sort((a, b) => a - b) })
    }
    for (const [id, row] of rows) {
      if (!wanted.has(id)) {
        row.element.remove()
        rows.delete(id)
      }
    }
    for (const { group, indices } of ranges) {
      let next = group.items.firstChild
      for (const i of indices) {
        const item = group.matches[i]
        let row = rows.get(item.id)
        if (!row) {
          row = create(item)
          row.control.dataset.package = item.id
          row.control.setAttribute('aria-pressed', String(item.id === active))
          rows.set(item.id, row)
        }
        if (row.item !== item) {
          row.update(item)
          row.item = item
        }
        if (row.index !== i || row.count !== group.matches.length) {
          row.index = i
          row.count = group.matches.length
          row.control.dataset.index = String(i)
          row.element.style.top = i * height + 'px'
          row.element.setAttribute('aria-posinset', String(i + 1))
          row.element.setAttribute('aria-setsize', String(row.count))
        }
        if (row.element === next) next = next.nextSibling
        else group.items.insertBefore(row.element, next)
      }
    }
  }

  function schedule() {
    if (frame || signal.aborted) return
    frame = window.requestAnimationFrame(() => {
      frame = null
      render()
    })
  }
  list.addEventListener('scroll', schedule, { passive: true, signal })
  // Consecutive Tab presses can arrive before the next animation frame.
  list.addEventListener('focusin', render, { signal })
  const resize = window.ResizeObserver && new window.ResizeObserver(schedule)
  resize?.observe(list)
  signal.addEventListener('abort', () => {
    resize?.disconnect()
    if (frame) window.cancelAnimationFrame(frame)
  }, { once: true })
  return {
    setItems, render,
    select(id) {
      if (id === active) return
      rows.get(active)?.control.setAttribute('aria-pressed', 'false')
      active = id
      rows.get(id)?.control.setAttribute('aria-pressed', 'true')
    },
    focus(id) { rows.get(id)?.control.focus({ preventScroll: true }) },
  }
}
