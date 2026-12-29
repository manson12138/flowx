import type { GraphRunTarget, SerializedError } from '@flowx/sdk'
import type { NodesService } from './nodes.ts'
import type { JournalEvent, RunStatus, RunView, WaitView } from './types.ts'

export interface RunFold extends RunView {
  guardCommands?: boolean
  workflowTitle?: string
  tail?: JournalEvent
  upstream?: Record<string, unknown>
  cancellationReason?: string
  calls: Map<number, JournalEvent>
  contextCalls: Set<number>
  waits: Map<string, WaitView>
}

const statuses = new Map<string, RunStatus>([
  ['run/completed', 'completed'], ['run/failed', 'failed'], ['run/cancelled', 'cancelled'],
  ['run/interrupted', 'interrupted'], ['run/retry-scheduled', 'retry_wait'], ['step/waiting', 'waiting'],
])

// A resolved wait, retry authorization or confirmed result leaves the run running.
export function statusFromTail(type?: string): RunStatus {
  return statuses.get(type ?? '') ?? 'running'
}

export function isTerminalStatus(status: RunStatus): status is 'completed' | 'failed' | 'cancelled' {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function openWait({ data, ts }: JournalEvent, runId: string): WaitView {
  const { waitId, callIndex, node, attempt, payload, responseSchema } = data
  if (typeof waitId !== 'string' || typeof callIndex !== 'number' || typeof node !== 'string' ||
      typeof attempt !== 'number') throw new Error('Invalid step/waiting event for run ' + runId)
  return {
    waitId, runId, callIndex, node, attempt, payload, responseSchema,
    ...(data.managed === true && { managed: true }),
    status: 'open', createdAt: ts,
  }
}

/** Index steps and waits in journal order. The first terminal event always wins. */
export function foldRun(runId: string, events: readonly JournalEvent[]): RunFold {
  // Replay needs the last outcome and the original input mode, not every attempt.
  const calls = new Map<number, JournalEvent>()
  const contextCalls = new Set<number>()
  const waits = new Map<string, WaitView>()
  let created: JournalEvent | undefined
  let terminalEvent: JournalEvent | undefined
  let guardCommands = false

  for (const event of events) {
    const { type, data } = event
    if (data.guardCommands === true && (type === 'run/created' || type === 'run/retried' || type === 'wait/resolved')) {
      guardCommands = true
    }
    if (type.startsWith('run/')) {
      if (type === 'run/created') created ??= event
      if (isTerminalStatus(statusFromTail(type))) terminalEvent ??= event
    }
    if (type.startsWith('step/') && typeof data.callIndex === 'number') {
      calls.set(data.callIndex, event)
      if (data.graphContext === true) contextCalls.add(data.callIndex)
    }
    if (type === 'step/waiting') {
      const wait = openWait(event, runId)
      waits.set(wait.waitId, wait)
    } else if (type === 'wait/resolved' && typeof data.waitId === 'string') {
      const wait = waits.get(data.waitId)
      if (!wait) continue
      wait.status = 'resolved'
      wait.resolvedAt = event.ts
      wait.resolvedPayload = data.payload
    }
  }

  const tail = terminalEvent ?? events.at(-1)
  const status = statusFromTail(tail?.type)
  const start = created?.data
  const fold: RunFold = {
    runId, tail, status, calls, contextCalls, waits, callCount: calls.size,
    definitionId: typeof start?.definitionId === 'string' ? start.definitionId : '',
    workflowInstanceId: typeof start?.workflowInstanceId === 'string' ? start.workflowInstanceId : '',
    revision: typeof start?.revision === 'string' ? start.revision : '',
    input: start?.input, createdAt: created?.ts, updatedAt: events.at(-1)?.ts,
  }
  if (start?.trigger !== undefined) fold.trigger = start.trigger
  if (guardCommands) fold.guardCommands = true
  if (typeof start?.workflowTitle === 'string') fold.workflowTitle = start.workflowTitle
  if (start?.target !== undefined) fold.target = start.target as GraphRunTarget
  if (start?.upstream !== undefined) fold.upstream = start.upstream as Record<string, unknown>
  if (status === 'completed') fold.output = tail!.data.output
  if (status === 'failed' && typeof tail?.data.failedCallIndex === 'number') fold.failedCallIndex = tail.data.failedCallIndex
  if (status === 'retry_wait') fold.retryAt = tail!.data.retryAt as string
  if (status === 'failed' || status === 'interrupted' || status === 'retry_wait') {
    fold.error = tail!.data.error as SerializedError | undefined
  }
  if (status === 'cancelled') {
    if (typeof tail?.data.reason === 'string') fold.cancellationReason = tail.data.reason
    for (const wait of waits.values()) if (wait.status === 'open') wait.status = 'cancelled'
  }
  if (status === 'waiting') fold.wait = waits.get(String(tail!.data.waitId))
  return fold
}

export function interruptedStep(fold: RunFold) {
  if (fold.status !== 'interrupted') return
  const tail = fold.tail!
  const index = tail.data.callIndex
  if (typeof index !== 'number') return
  const started = fold.calls.get(index)
  if (started?.type !== 'step/started' || typeof started.data.attempt !== 'number') return
  return { callIndex: index, attempt: started.data.attempt, started: started.data, seq: tail.seq }
}

export function toRunView(fold: RunFold, nodes?: NodesService): RunView {
  const { tail, calls, contextCalls, waits, upstream, workflowTitle, cancellationReason, guardCommands, ...view } = fold
  const step = interruptedStep(fold)
  if (nodes && step) {
    const { callIndex, attempt, started } = step
    const name = String(started.node)
    const node = nodes.get(name)
    const canConfirm = started.effect === 'external' && node?.effect === 'external' && !node.resumeKey
    view.interruption = { callIndex, attempt, node: name, canConfirm }
  }
  return view
}
