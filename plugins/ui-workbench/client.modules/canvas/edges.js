import { escapeAttr, h } from '@flowx/client-modules/ui'
import { worldEl } from './viewport.js'
import { activeGraph, activeSelectedNodeId } from '../model/graph.js'
import { historyActiveEdgeIds } from '../model/history.js'

export function edgeColor(port) {
  if (port === 'true' || port === 'body') return 'var(--fx-edge-positive)'
  if (port === 'false' || port === 'done') return 'var(--fx-edge-alternate)'
  return 'var(--fx-edge)'
}

export function connectionPath({ x: sx, y: sy }, { x: tx, y: ty }) {
  const dx = tx - sx
  const offset = dx > 0 ? dx / 2 : Math.max(46, Math.sqrt(-dx) * 7)
  return `M ${sx} ${sy} C ${sx + offset} ${sy}, ${tx - offset} ${ty}, ${tx} ${ty}`
}

// Each mounted card owns a short list of references to its incident edges.
// A new world (including read-only playback) never reuses another world's DOM.
const incident = new WeakMap()

function measureEdge({ source, target, port }, moving, position) {
  const from = edgePortAnchor(source, port ? 'out:' + port : 'out', moving === source ? position : undefined) || {
    x: source.offsetLeft + source.offsetWidth, y: source.offsetTop + source.offsetHeight / 2,
  }
  const to = edgePortAnchor(target, 'in', moving === target ? position : undefined) || {
    x: target.offsetLeft, y: target.offsetTop + target.offsetHeight / 2,
  }
  return { d: connectionPath(from, to), x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
}

function paintEdge({ line, hit, button }, geometry) {
  line.setAttribute('d', geometry.d)
  hit.setAttribute('d', geometry.d)
  // The point-symmetric handles also bisect the arc length here.
  if (button) {
    button.style.left = geometry.x + 'px'
    button.style.top = geometry.y + 'px'
  }
}

export function positionCard(app, card, position) {
  const edges = incident.get(card)
  const geometry = edges?.map(edge => measureEdge(edge, card, position))
  card.style.left = position.x + 'px'
  card.style.top = position.y + 'px'
  if (!edges) return drawEdges(app)
  edges.forEach((edge, i) => paintEdge(edge, geometry[i]))
}

function drawEditorEdges(svg, world, nodes, edges) {
  const buttons = new Map([...world.querySelectorAll('[data-insert-edge]')].map(el => [el.dataset.insertEdge, el]))
  const lines = new Map([...svg.querySelectorAll('[data-edge-line]')].map(el => [el.dataset.edgeLine, el]))
  const hits = new Map([...svg.querySelectorAll('[data-edge-id]')].map(el => [el.dataset.edgeId, el]))
  for (const card of nodes.values()) incident.set(card, [])
  const pending = []
  for (const { id, from, to, fromPort: port } of edges) {
    const source = nodes.get(from)
    const target = nodes.get(to)
    if (!source || !target) continue
    const line = lines.get(id) || h('path', { class: 'fx-edge-line', 'data-edge-line': id })
    const hit = hits.get(id) || h('path', { class: 'fx-edge-hit', 'data-edge-id': id })
    lines.delete(id)
    hits.delete(id)
    const edge = { source, target, port, line, hit, button: buttons.get(id) }
    incident.get(source).push(edge)
    incident.get(target).push(edge)
    pending.push([edge, measureEdge(edge)])
  }
  for (const stale of [...lines.values(), ...hits.values()]) stale.remove()
  for (const [edge, geometry] of pending) {
    edge.line.setAttribute('stroke', edgeColor(edge.port))
    paintEdge(edge, geometry)
    if (!edge.line.parentNode) svg.append(edge.line, edge.hit)
  }
}

export function drawEdges(app) {
  const { state } = app
  const svg = app.rootEl && app.rootEl.querySelector('[data-edges]')
  const world = worldEl(app)
  if (!svg || !world) return
  const graph = activeGraph(state)
  const nodeEls = new Map([...world.querySelectorAll('.fx-node')].map((el) => [el.dataset.nodeId, el]))
  if (!state.history.open) {
    drawEditorEdges(svg, world, nodeEls, graph?.edges || [])
    highlightEdgePorts(app, state.selectedEdgeId)
    return
  }
  const activeHistoryEdges = historyActiveEdgeIds(state)
  const flowEdgeIds = new Set(state.history.flow?.edgeIds)
  const edgePathById = new Map()
  const parts = []
  for (const edge of graph?.edges || []) {
    const source = nodeEls.get(edge.from)
    const target = nodeEls.get(edge.to)
    if (!source || !target) continue
    const port = edge.fromPort
    const { d } = measureEdge({ source, target, port })
    edgePathById.set(edge.id, d)
    const historyClass = activeHistoryEdges.has(edge.id) ? ' fx-edge-history-active' : ' fx-edge-history-dim'
    const flowClass = flowEdgeIds.has(edge.id) ? ' fx-edge-flow-edge' : ''
    parts.push(
      `<path class="fx-edge-line${historyClass}${flowClass}" data-edge-line="${escapeAttr(edge.id)}" d="${d}" stroke="${edgeColor(port)}"></path>`,
    )
  }
  if (state.history.flow?.edgeIds?.length) {
    const flowParts = state.history.flow.edgeIds
      .map((edgeId) => edgePathById.get(edgeId))
      .filter(Boolean)
    if (flowParts.length > 0) {
      const flowPath = flowParts.join(' ')
      const duration = Math.max(1, flowParts.length * 0.65).toFixed(2)
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      parts.push(`<path class="fx-edge-flow" data-flow-path="" d="${flowPath}"></path>`)
      if (!reduceMotion) {
        parts.push(
          `<circle class="fx-flow-dot" r="4.2"><animateMotion dur="${duration}s" repeatCount="indefinite" path="${escapeAttr(flowPath)}"></animateMotion></circle>`,
        )
      }
    }
  }
  svg.innerHTML = parts.join('')
}

export function edgePortAnchor(nodeEl, portName, position) {
  const port = [...nodeEl.querySelectorAll('.fx-port')].find((element) => element.dataset.port === portName)
  if (!port) return null
  return {
    x: (position?.x ?? nodeEl.offsetLeft) + nodeEl.clientLeft + port.offsetLeft + port.offsetWidth / 2,
    y: (position?.y ?? nodeEl.offsetTop) + nodeEl.clientTop + port.offsetTop + port.offsetHeight / 2,
  }
}

export function highlightEdgePorts(app, id) {
  const { state } = app
  app.rootEl.querySelectorAll('.fx-port.highlight').forEach((port) => port.classList.remove('highlight'))
  if (!id || state.history.open) return
  const edge = state.draft?.edges.find((item) => item.id === id)
  if (!edge) return
  const fromPort = edge.fromPort
  const out = fromPort ? `out:${fromPort}` : 'out'
  for (const node of app.rootEl.querySelectorAll('.fx-node')) {
    const port = node.dataset.nodeId === edge.from ? out : node.dataset.nodeId === edge.to ? 'in' : null
    if (port) node.querySelector(`[data-port="${port}"]`)?.classList.add('highlight')
  }
}

export function updateSelectionClasses(app) {
  const { state } = app
  if (!app.rootEl) return
  highlightEdgePorts(app, state.selectedEdgeId)
  const selectedId = activeSelectedNodeId(state)
  for (const el of app.rootEl.querySelectorAll('.fx-node')) {
    el.classList.toggle('selected', el.dataset.nodeId === selectedId)
  }
}

export function clearConnection(app) {
  const { state } = app
  app.rootEl.classList.remove('is-connecting')
  for (const port of app.connectState.inputs) port.classList.remove('available', 'snap-target')
  app.rootEl.querySelector('.fx-port.connecting')?.classList.remove('connecting')
  app.rootEl.querySelector('#fx-edge-temp')?.setAttribute('d', '')
  app.connectState = null
  highlightEdgePorts(app, state.selectedEdgeId)
}
