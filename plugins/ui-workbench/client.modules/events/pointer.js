import { beginConnect, endConnect, updateTempEdge } from './connection.js'
import { deleteEdge } from '../actions/graph.js'
import { clearActiveSelection, selectEdge, selectNode } from '../actions/selection.js'
import { positionCard } from '../canvas/edges.js'
import { applyTransform, canvasEl, clamp, followLiveStep, revealSelectedNode, setZoom } from '../canvas/viewport.js'
import { activeGraph, nodeById } from '../model/graph.js'
import { scheduleAutosave } from '../actions/autosave.js'

function capturePointer(app, event) {
  try {
    app.rootEl.setPointerCapture?.(event.pointerId)
  } catch {
    // The pointer may have been released before capture.
  }
}

function beginPan(app, event, canvas) {
  const { state } = app
  app.dragState = {
    kind: 'pan',
    pointerId: event.pointerId,
    canvas,
    startX: event.clientX,
    startY: event.clientY,
    panX: state.panX,
    panY: state.panY,
    fitOnPanelClose: state.fitOnPanelClose,
    moved: false,
  }
  canvas.classList.add('panning')
  capturePointer(app, event)
}

export function onDoubleClick(app, event) {
  const { state } = app
  if (state.history.open || !state.draft) return
  const hit = event.target.closest?.('[data-edge-id], [data-insert-edge]')
  if (!hit) return
  window.clearTimeout(app.pendingInsert)
  const id = hit.dataset.edgeId ?? hit.dataset.insertEdge
  const edge = state.draft.edges.find((item) => item.id === id)
  if (edge) deleteEdge(app, edge)
}

export function onPointerDown(app, event) {
  const { state } = app
  if (!app.rootEl || event.button !== 0 || event.ctrlKey) return
  if (app.dragState || app.connectState || event.isPrimary === false || (!state.history.open && !state.draft)) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('[data-action]:not([data-action="select-node"]), .fx-step-picker, .fx-terminal')) return
  if (target.closest('.fx-topbar, .fx-sidebar, .fx-runpanel, .fx-zoom-bar, .fx-playbar')) return

  const canvas = target.closest('.fx-canvas')
  if (state.history.open) {
    if (canvas) beginPan(app, event, canvas)
    return
  }

  const portEl = target.closest('[data-port]')
  const port = portEl?.getAttribute('data-port')
  if (port === 'in') return
  if (portEl && port?.startsWith('out')) {
    const nodeEl = portEl.closest('.fx-node')
    if (!nodeEl) return
    event.preventDefault()
    event.stopPropagation()
    beginConnect(app, nodeEl.getAttribute('data-node-id'), portEl, event)
    capturePointer(app, event)
    return
  }
  const edgeEl = target.closest('[data-edge-id]')
  if (edgeEl) {
    event.preventDefault()
    selectEdge(app, edgeEl.getAttribute('data-edge-id'), event.clientX, event.clientY)
    return
  }
  const nodeEl = target.closest('.fx-node')
  if (nodeEl) {
    const node = nodeById(state, nodeEl.getAttribute('data-node-id'))
    if (!node) return
    event.preventDefault()
    app.dragState = {
      kind: 'node',
      pointerId: event.pointerId,
      node,
      nodeEl,
      startX: event.clientX,
      startY: event.clientY,
      initial: { x: node.position?.x ?? 120, y: node.position?.y ?? 220 },
      moved: false,
    }
    nodeEl.classList.add('dragging')
    capturePointer(app, event)
    return
  }
  // Leave the press uncaptured for the shell's native mousedown handler.
  if (canvas && !app.get('shell')?.canDragWindow?.(event)) beginPan(app, event, canvas)
}

function dragPosition(drag, event, zoom) {
  return {
    x: Math.round(drag.initial.x + (event.clientX - drag.startX) / zoom),
    y: Math.round(drag.initial.y + (event.clientY - drag.startY) / zoom),
  }
}

export function onPointerMove(app, event) {
  const { state } = app
  if ((app.connectState || app.dragState)?.pointerId !== event.pointerId) return
  if (app.connectState) {
    updateTempEdge(app, event.clientX, event.clientY)
    return
  }
  if (!app.dragState) return
  if (app.dragState.kind === 'node') {
    const drag = app.dragState
    if (!drag.moved && Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) <= 2) return
    drag.moved = true
    // Preview in the DOM so a pending field save can't capture a partial drag.
    drag.position = dragPosition(drag, event, state.zoom)
    drag.frame ??= window.requestAnimationFrame(() => {
      drag.frame = null
      if (app.dragState === drag && app.rootEl?.contains(drag.nodeEl)) positionCard(app, drag.nodeEl, drag.position)
    })
  } else if (app.dragState.kind === 'pan') {
    const dx = event.clientX - app.dragState.startX
    const dy = event.clientY - app.dragState.startY
    if (!app.dragState.moved && Math.abs(dx) + Math.abs(dy) > 2) app.dragState.moved = true
    if (!state.history.open && app.dragState.moved) state.fitOnPanelClose = false
    state.panX = app.dragState.panX + dx
    state.panY = app.dragState.panY + dy
    applyTransform(app)
  }
}

export function onPointerUp(app, event) {
  if ((app.connectState || app.dragState)?.pointerId !== event.pointerId) return
  if (app.connectState) {
    endConnect(app, event)
    return
  }
  if (!app.dragState) return
  const current = app.dragState
  app.dragState = null
  if (current.kind === 'node') {
    if (current.frame != null) window.cancelAnimationFrame?.(current.frame)
    current.nodeEl.classList.remove('dragging')
    if (!app.rootEl?.contains(current.nodeEl)) return
    if (current.moved) {
      const { initial } = current
      const position = event.type === 'pointerup' ? dragPosition(current, event, app.state.zoom) : initial
      positionCard(app, current.nodeEl, position)
      if (position.x !== initial.x || position.y !== initial.y) {
        current.node.position = position
        scheduleAutosave(app)
      }
    } else if (event.type === 'pointerup') {
      selectNode(app, current.node.id)
      revealSelectedNode(app)
    }
  } else if (current.kind === 'pan') {
    current.canvas.classList.remove('panning')
    if (event.type !== 'pointerup') {
      app.state.panX = current.panX
      app.state.panY = current.panY
      app.state.fitOnPanelClose = current.fitOnPanelClose
      applyTransform(app)
    } else if (!current.moved) clearActiveSelection(app)
    else followLiveStep(app)
  }
}

export function cancelGesture(app) {
  const gesture = app.connectState || app.dragState
  if (!gesture) return
  const { pointerId } = gesture
  onPointerUp(app, { type: 'pointercancel', pointerId })
  if (app.rootEl.hasPointerCapture?.(pointerId)) app.rootEl.releasePointerCapture(pointerId)
}

export function onWheel(app, event) {
  const { state } = app
  if (!activeGraph(state) || !app.rootEl) return
  const target = event.target
  if (!(target instanceof Element) || !target.closest('.fx-canvas')) return
  if (target.closest('.fx-runpanel, .fx-sidebar, .fx-playbar, .fx-terminal-log')) return
  event.preventDefault()
  const canvas = canvasEl(app)
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  const factor = Math.exp(-event.deltaY * 0.0012)
  setZoom(app, state.zoom * clamp(factor, 0.8, 1.25), px, py)
}
