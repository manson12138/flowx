import { historyFlowEdgesForStep, historyNodeById, syncHistoryFlow } from '../model/history.js'
import { renderEditor } from '../views/editor.js'

const HISTORY_PLAY_BASE_MS = 900

export function historySetStep(state, index) {
  const hist = state.history
  const step = hist.steps[index] || null
  hist.currentStepIndex = step ? index : null
  hist.selectedNodeId =
    step && step.graphNodeId && historyNodeById(state, step.graphNodeId) ? step.graphNodeId : null
  hist.flow = step ? historyFlowEdgesForStep(state, step) : null
}

export function stopHistoryPlayback(app) {
  const { state } = app
  if (app.historyPlayTimer !== null) {
    window.clearTimeout(app.historyPlayTimer)
    app.historyPlayTimer = null
  }
  state.history.playing = false
}

export function historySelectStep(app, index) {
  const { state } = app
  const hist = state.history
  if (!Number.isInteger(index) || index < 0 || index >= hist.steps.length) return
  if (index >= hist.revealedCount) return
  stopHistoryPlayback(app)
  historySetStep(state, index)
  renderEditor(app)
}

export function selectHistoryNode(app, id) {
  const { state } = app
  const hist = state.history
  const node = historyNodeById(state, id)
  if (!node) return
  stopHistoryPlayback(app)
  hist.selectedNodeId = id
  if (hist.steps[hist.currentStepIndex]?.graphNodeId !== id) {
    const step = hist.byNode.get(id)?.findLast(s => s.index < hist.revealedCount && s.graphNodeId === id)
    hist.currentStepIndex = step?.index ?? null
  }
  syncHistoryFlow(state)
  renderEditor(app)
}

export function historyClearSelection(app, overview = false) {
  const { state } = app
  const hist = state.history
  stopHistoryPlayback(app)
  if (overview) hist.revealedCount = hist.steps.length
  historySetStep(state, null)
  if (!overview) syncHistoryFlow(state)
  renderEditor(app)
}

function reveal(state, count) {
  state.history.revealedCount = count
  historySetStep(state, count - 1)
}

export function moveHistory(app, direction) {
  const { state } = app
  const { steps, revealedCount, currentStepIndex } = state.history
  const total = steps.length
  if (!total) return
  stopHistoryPlayback(app)
  // During playback move the visible boundary. Once fully revealed, move only the selection.
  if (revealedCount < total) reveal(state, Math.max(0, revealedCount + direction))
  else if (currentStepIndex !== null) historySetStep(state, Math.max(0, Math.min(total - 1, currentStepIndex + direction)))
  else if (direction > 0) reveal(state, 1)
  else historySetStep(state, total - 1)
  renderEditor(app)
}

export function scheduleHistoryTick(app) {
  const { state } = app
  if (app.historyPlayTimer !== null) window.clearTimeout(app.historyPlayTimer)
  const delay = Math.max(80, Math.round(HISTORY_PLAY_BASE_MS / (state.history.speed || 1)))
  app.historyPlayTimer = window.setTimeout(() => {
    app.historyPlayTimer = null
    const hist = state.history
    if (!hist.open || !hist.playing) return
    // Rebuilding the page would dismiss the open speed or occurrence menu.
    if (app.rootEl?.querySelector('.fx-dropdown[aria-expanded=true]')) return scheduleHistoryTick(app)
    if (hist.revealedCount < hist.steps.length) reveal(state, hist.revealedCount + 1)
    if (hist.revealedCount >= hist.steps.length) hist.playing = false
    renderEditor(app)
    if (hist.playing) scheduleHistoryTick(app)
  }, delay)
}

export function historyTogglePlay(app) {
  const { state } = app
  const hist = state.history
  const total = hist.steps.length
  if (total === 0) return
  if (hist.playing) {
    stopHistoryPlayback(app)
    renderEditor(app)
    return
  }
  if (!hist.revealedCount || hist.revealedCount >= total) reveal(state, 0)
  hist.playing = true
  renderEditor(app)
  scheduleHistoryTick(app)
}
