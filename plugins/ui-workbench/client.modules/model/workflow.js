import { workflowState } from './state.js'
import { clone } from './values.js'
import { clearPendingRun } from './history.js'

export function viewWorkflow(workflow) {
  return {
    id: workflow.id,
    revision: workflow.revision,
    check: workflow.check,
    triggers: workflow.triggers || [],
    triggersEnabled: workflow.triggersEnabled !== false,
    needsManualEnable: workflow.needsManualEnable,
    hasExternalTrigger: workflow.hasExternalTrigger,
    title: workflow.title || workflow.id,
    description: workflow.description || '',
    graph: {
      nodes: workflow.graph.nodes.map((node) => ({
        ...node,
        position: node.position || { x: 120, y: 220 },
      })),
      edges: workflow.graph.edges,
    },
  }
}

export function applyWorkflow(state, workflow = null) {
  clearPendingRun(state)
  Object.assign(state, workflowState())
  state.selectedWorkflowId = workflow?.id ?? null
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
