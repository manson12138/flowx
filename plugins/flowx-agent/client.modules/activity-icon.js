import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { icon } from './ui.js'

// Only the live header gets a second layer. The ordinary icon and its
// viewport stay mounted across tool updates and reduced-motion changes.
const motions = {
  book: 'reading', folder: 'code-searching', terminal: 'code-thinking', search: 'search',
  web: 'web-search', desktop: 'computer', browser: 'computer', knowledge: 'internal-knowledge',
}

function path(d, className) {
  return h('path', { d, className })
}

function frames(name, ref) {
  const layer = (...children) => h('g', { key: name, ref, 'data-motion': name }, ...children)
  switch (name) {
    case 'reading':
      return layer(path('M12 9Q9 6 3 6v13q5 0 9 2 4-2 9-2V6q-6 0-9 3v12'),
        path('M12 21q2-4 6-5V3q-4 1-6 6', 'ag-page'))
    case 'search':
      return layer(path('M16 16l5 5'), h('g', { transform: 'rotate(45 10.5 10.5)' },
        h('circle', { className: 'ag-lens', cx: 10.5, cy: 10.5, r: 7.5, vectorEffect: 'non-scaling-stroke', strokeWidth: 1 })))
    case 'code-searching':
    case 'code-thinking':
      // Nested SVG clips moving output without shared clipPath IDs.
      return layer(h('rect', { x: 3.5, y: 3.5, width: 17, height: 17, rx: 3.5 }),
        h('svg', { x: 6, y: 6, width: 12, height: 12, overflow: 'hidden' },
          name === 'code-searching'
            ? path('M2 2h8M2 6h4M2 10h6M2 14h3M2 18h8M2 22h4M2 26h6', 'ag-code-lines')
            : h('g', { className: 'ag-terminal-lines' }, path('M2 3.5 4.5 6 2 8.5'),
                path('M7 8.5h3', 'ag-terminal-caret'), path('M2 15h8M2 21h5M2 27h7M2 33h4M2 39.5 4.5 42 2 44.5M7 44.5h3'))))
    case 'web-search':
      return layer(path('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18'),
        path('M12 3c-6 5-6 13 0 18 6-5 6-13 0-18Z', 'ag-meridian'))
    case 'internal-knowledge':
      return layer(h('g', { className: 'ag-orbit' }, [0, 120, 240].map(angle =>
        h('circle', { key: angle, cx: 12, cy: 5, r: 3, transform: 'rotate(' + angle + ' 12 12)' }))))
    case 'computer':
      return layer(h('g', { className: 'ag-pointer' }, path('M8 7l4.6 12 2.1-5.1 5.1-2.1Z'),
        path('M5.5 4.5l-2-2M4.5 8H2m7-4V1.5', 'ag-click')))
  }
}

function alternate(row) {
  if (!row || row.type === 'dynamic') return
  if (row.category === 'skill' && row.glyph === 'tool') return 'reading'
  if (row.type === 'tool' && row.category !== 'command') return
  return motions[row.glyph]
}

export function ActivityIcon({ glyph, executing, between }) {
  const layer = useRef(null)
  const [finishing, finish] = useState(null)
  const [hidden, setHidden] = useState(document.hidden)
  const next = alternate(executing)
  const motion = next || (between && finishing?.glyph === glyph && finishing.name)
  // A page turn or magnifier flip can finish its current cycle between
  // calls. Approvals, a new glyph and closed groups must stop immediately.
  useLayoutEffect(() => {
    if (!hidden && (next === 'reading' || next === 'search')) {
      finish({ glyph, name: next })
      return
    }
    const animation = motion && !hidden && layer.current?.querySelector('.ag-lens,.ag-page')?.getAnimations?.()[0]
    const duration = animation?.effect?.getTiming().duration
    if (!duration || typeof animation.currentTime !== 'number') {
      finish(null)
      return
    }
    const timer = setTimeout(() => finish(null), duration - animation.currentTime % duration)
    return () => clearTimeout(timer)
  }, [next, motion, glyph, hidden])
  useEffect(() => {
    if (!motion) return
    const update = () => setHidden(document.hidden)
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [motion])
  return icon(glyph, 16, motion && !hidden && frames(motion, layer))
}
