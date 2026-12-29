import { apiRequest } from '@flowx/client-modules/ui'
import { clone, sameValue } from '../model/values.js'
import { applyWorkflow, viewWorkflow } from '../model/workflow.js'
import { refreshWorkflowGraph, renderEditor } from '../views/editor.js'
import { renderWorkflowTree, updateWorkflowStatuses } from '../views/workflow-tree.js'
import { displayTitle } from './title.js'

function canReplace(app, item) {
  if (item.edit || item.invalidFields?.size || item.savingTriggers || item.titleSave || document.querySelector('.fx-modal[open]')) return false
  if (app.tree?.querySelector('[data-workflow-title]')?.dataset.workflowTitle === item.id) return false
  if (item !== app.state.workflow || app.state.history.open) return true
  return !app.dragState && !app.connectState && !app.confirmingEdit &&
    !app.rootEl.querySelector('input:focus, textarea:focus, .fx-dropdown:focus, [data-sidebar] .invalid, dialog[open], .fx-node-menu')
}

function replaceWorkflow(app, item, saved) {
  const { state } = app
  const next = viewWorkflow(saved)
  const redraw = item === state.workflow && !sameValue(item.graph, next.graph)
  Object.assign(item, next, { checkRequest: null })
  displayTitle(app, item, next.title)
  if (!redraw) return
  state.draft = clone(item.graph)
  if (!state.draft.nodes.some(node => node.id === state.selectedNodeId)) {
    state.selectedNodeId = state.helpNodeId = null
  }
  if (!state.draft.edges.some(edge => edge.id === state.selectedEdgeId)) state.selectedEdgeId = null
  refreshWorkflowGraph(app)
}

// Agent can create a manual workflow and then publish a schedule under the same ID.
// Compare the lightweight overview first. A protected editor retries on the next poll.
export async function discoverWorkflows(app, overview) {
  const { state } = app
  const blocked = () => !app.rootEl || app.importing || state.loading || state.busy || state.error
  if (blocked()) return
  const known = new Map(state.workflows.map(item => [item.id, {
    item, revision: item.revision, title: item.title, enabled: item.triggersEnabled,
  }]))
  const changed = overview?.filter(({ id, revision, title }) => {
    const item = known.get(id)?.item
    return !item || ((item.revision !== revision || item.title !== title) && canReplace(app, item))
  })
  const removed = overview && state.workflows.some(item => !state.overview.has(item.id) && canReplace(app, item))
  if (changed && !changed.length && !removed) return
  const request = app.workflowRequest = Symbol()
  // Only fetch the affected graph for an edit. Batch additions and removals in one snapshot.
  const single = changed?.length === 1 && known.has(changed[0].id) && !removed
  const result = await apiRequest(single ? '/workflows/' + encodeURIComponent(changed[0].id) : '/workflows').catch(() => null)
  if (!result || blocked() || app.workflowRequest !== request) return
  const saved = new Map((single ? [result.workflow] : result.workflows).filter(item => item.graph).map(item => [item.id, item]))
  const existing = new Set(state.workflows.map(item => item.id))
  const added = [...saved.values()].filter(item => !known.has(item.id) && !existing.has(item.id)).map(viewWorkflow)
  const deleted = new Set()
  for (const item of state.workflows) {
    const before = known.get(item.id)
    if (before?.item !== item || before.revision !== item.revision || before.title !== item.title ||
        before.enabled !== item.triggersEnabled) continue
    const workflow = saved.get(item.id)
    if (!workflow) {
      if (!single && !(state.history.open && item === state.workflow) && canReplace(app, item)) deleted.add(item)
    } else if ((item.revision !== workflow.revision || item.title !== (workflow.title || item.id)) && canReplace(app, item)) {
      replaceWorkflow(app, item, workflow)
    }
  }
  state.workflows = [...added, ...state.workflows.filter(item => !deleted.has(item))]
  if ((!state.workflow && added.length) || deleted.has(state.workflow)) {
    applyWorkflow(state, state.workflows[0])
    renderEditor(app)
    if (state.workflow) app.refreshRunsQueued ??= { silent: true }
  } else if (added.length || deleted.size) {
    renderWorkflowTree(app)
  } else {
    updateWorkflowStatuses(app)
  }
}
