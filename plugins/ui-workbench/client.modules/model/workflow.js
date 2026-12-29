import { workflowState } from './state.js'
import { clone } from './values.js'
import { clearPendingRun } from './history.js'

// A graph save must not overwrite a concurrent rename or the open editor's draft.
export function graphFields({ graph, revision, check, triggers, triggersEnabled, needsManualEnable, hasExternalTrigger }) {
  return { graph, revision, check, triggers, triggersEnabled, needsManualEnable, hasExternalTrigger }
}

export function viewWorkflow(workflow) {
  return {
    ...graphFields(workflow),
    triggers: workflow.triggers || [],
    triggersEnabled: workflow.triggersEnabled !== false,
    id: workflow.id,
    title: workflow.title || workflow.id,
    description: workflow.description || '',
    graph: {
      nodes: workflow.graph.nodes.map(node => node.position ? node : { ...node, position: { x: 120, y: 220 } }),
      edges: workflow.graph.edges,
    },
  }
}

export function applyWorkflow(state, workflow = null) {
  clearPendingRun(state)
  Object.assign(state, workflowState())
  state.workflow = workflow
  state.draft = workflow ? workflow.edit?.draft ?? clone(workflow.graph) : null
}

export function hasAutomaticTrigger(workflow) {
  return workflow?.hasExternalTrigger || workflow?.triggers?.some((trigger) => trigger.type !== 'manual')
}

export function isPendingEnable(workflow) {
  return workflow?.needsManualEnable && !workflow.triggersEnabled && !workflow.edit &&
    !workflow.check?.issues?.length && !workflow.check?.incompleteReason && hasAutomaticTrigger(workflow)
}
