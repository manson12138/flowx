import { randomUUID } from 'node:crypto'
import { blockedCommand, blockedToolCommand } from '@flowx/sdk/commands'
import { safeText } from '@flowx/discovery/privacy'
import type { BlobStore } from '@flowx/blobs'
import { HttpError, type eventStream } from '@flowx/server'
import type { agentStore, Chat, Turn, TurnInput } from './store.ts'
import type { AgentPolicy, FileChange, ChannelMessage, Answer, Item, TurnSink } from './provider.ts'
import type { channelDialog, ChannelPrompt, Request } from './channel-dialog.ts'
import type { channelProgress } from './channel-progress.ts'
import { storeDetails, type StoredDetails } from './tool-images.ts'
import { filePrompt, type Attachment } from './attachments.ts'
import { issueKey, type TaskOrigin } from './tasks.ts'
import { answerMessage } from './answers.ts'

interface Active {
  replacing?: string
  entry: Chat
  done: Promise<void>
  origin?: TaskOrigin
  launch(): void
  revokeChannelPermissions(): void
  turn: Turn
  controller: AbortController
  steer?(message: TurnInput): Promise<void>
  question?: Request & { async: true }
  pending: Map<string, { request: Request; reply(answer: Answer): void }>
  pendingDetails: Map<string, StoredDetails>
  finish(error?: string): void
}

export interface TurnOptions {
  responses?: Item['responses']
  manualMode?: string
  edit?: { turn: string; session?: string }
  recordPosition?: boolean
  files?: Attachment[]
  signal?: AbortSignal
  origin?: TaskOrigin
  message?: ChannelMessage
  direct?: boolean
  approvalChat?: string
  workflowApproval?(turn: string, prompt?: ChannelPrompt): void
  dialog?: ReturnType<typeof channelDialog>
  progress?: ReturnType<typeof channelProgress>
}

export function requests(job?: Active) {
  const list = job ? Array.from(job.pending.values(), p => p.request) : []
  if (job?.question) list.push(job.question)
  return list
}

export function turnQueue(store: ReturnType<typeof agentStore>, send: ReturnType<typeof eventStream>,
  blobs: () => BlobStore | undefined, activityChanged: () => void) {
  const active = new Map<string, Active>()
  // One job per chat. Queued jobs and direct deliveries don't run an Agent.
  const runningChats = new Set<string>()
  // Providers can start a fresh process per turn. Keep grants local to this live chat.
  type Grants = Map<string, { provider: string; project: string; keys: Set<string> }>
  const grants: Grants = new Map()

  function stopTurns(providerId?: string) {
    for (const [id, grant] of grants) if (!providerId || grant.provider === providerId) grants.delete(id)
    // Detach the whole batch before finish() can promote another job in it.
    const stopped = [...active.values()].filter(job => !providerId || job.entry.provider === providerId)
    for (const job of stopped) active.delete(job.entry.id)
    for (const job of stopped) {
      job.controller.abort()
      job.finish()
    }
  }

  // Jobs for one project are in FIFO order. A blocked job holds its place.
  function dispatch(project: string, limit = store.tasks.settings().concurrency) {
    let occupied = 0
    const issues = new Set<string>()
    for (const job of active.values()) {
      if (job.entry.project !== project || !job.origin) continue
      const { issue, worktree } = job.origin
      const key = issue && issueKey(issue)
      if (occupied >= limit || (!worktree && occupied) || (key && issues.has(key))) break
      if (job.turn.status === 'queued') job.launch()
      if (!worktree) break
      if (key) issues.add(key)
      occupied++
    }
  }

  function dispatchQueued(limit: number) {
    const projects = new Set<string>()
    for (const job of active.values()) if (job.turn.status === 'queued') projects.add(job.entry.project)
    for (const project of projects) dispatch(project, limit)
  }

  function enqueue(entry: Chat, input: TurnInput, options: TurnOptions & { policy: AgentPolicy; autoMode?: string; clearSession?: boolean },
    execute: (turn: Turn, sink: TurnSink) => Promise<void>) {
    const { origin } = options
    const done = Promise.withResolvers<void>()
    // Provider deltas replace an item by id without disturbing transcript order.
    const items = new Map<string, Item>()
    let changes: FileChange[] | undefined
    const pendingDetails = new Map<string, StoredDetails>()
    const turn: Turn = {
      id: randomUUID(), chat: entry.id, status: origin ? 'queued' : 'running',
      get items() { return Array.from(items.values()) },
    }
    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    const running = () => turn.status === 'running' && !signal.aborted
    // Keep local history until the provider accepts the replacement, even after a native revert.
    const edit = options.edit
    store.start(options.manualMode ? { ...entry, mode: options.manualMode } : entry, turn, input, origin, options.message?.id,
      options.recordPosition ? undefined : edit?.turn)
    let timer: NodeJS.Timeout | undefined
    let started: number
    let sending = false
    let messageAt: number | undefined
    let autoReview: (() => Promise<void>) | undefined
    let permissionsChanged = false
    // Session grants from an unattended job cannot authorize another run or a personal chat.
    const sessionGrants: Grants = origin ? new Map() : grants
    function syncDialog() {
      const first = job.pending.values().next().value
      if (origin && options.workflowApproval) {
        // Never forward model questions, conversation content, or the final reply.
        const workflow = safeText(origin.workflowTitle || origin.definitionId || '工作流').replace(/[\r\n]/g, ' ').slice(0, 100)
        const node = safeText(origin.nodeId || '步骤 ' + origin.callIndex).replace(/[\r\n]/g, ' ')
        options.workflowApproval(turn.id, running() && first && !first.request.questions ? {
          turn: turn.id, ...first, autoReview,
          workflow: '工作流 · ' + workflow + ' · ' + node + ' · ' + origin.runId.slice(0, 8),
        } : undefined)
      }
      if (!options.dialog) return
      options.progress?.waiting(!!job.pending.size || !!job.question)
      if (first && running()) {
        options.dialog.update({ turn: turn.id, ...first, autoReview: first.request.questions ? undefined : autoReview })
        return
      }
      const request = job.question
      if (request && ((job.steer && running()) || turn.status === 'completed')) {
        const steer = job.steer
        options.dialog.update({ turn: turn.id, request, reply: steer && (async answer =>
          steer(answerMessage(request.questions, answer.answers))) })
      } else options.dialog.update()
    }
    function flush(refresh = false, reloadInput = false) {
      clearTimeout(timer)
      timer = undefined
      store.save(turn, messageAt, pendingDetails, changes, options.clearSession)
      pendingDetails.clear()
      messageAt = undefined
      send('turn', { turn, requests: requests(job) })
      if (refresh) {
        syncDialog()
        send('refresh', reloadInput ? { started: entry.id } : undefined)
      }
    }
    const job: Active = {
      replacing: options.recordPosition ? edit?.turn : undefined,
      turn, controller, pending: new Map(), pendingDetails, entry, origin, done: done.promise,
      revokeChannelPermissions() {
        // A switch back to the same mode must not revive an old approval.
        permissionsChanged = true
        autoReview = undefined
        for (const { request } of job.pending.values()) delete request.sessionHint
        flush(true)
      },
      launch() {
        started = performance.now()
        if (turn.status === 'queued') {
          turn.status = 'running'
          flush(true)
        }
        if (!options.direct) {
          runningChats.add(entry.id)
          activityChanged()
        }
        options.progress?.start(turn)
        void Promise.resolve().then(() => execute(turn, sink))
          .then(() => job.finish(), e => job.finish(e?.message || 'Agent 连接异常'))
      },
      finish(error) {
        if (turn.status !== 'running' && turn.status !== 'queued') return
        options.progress?.stop()
        if (changes?.length) turn.changes = changes.map(({ path, added, removed }) => ({ path, added, removed }))
        turn.status = signal.aborted ? 'interrupted' : error ? 'failed' : 'completed'
        const transcript = turn.items
        if (turn.status === 'completed' && transcript.some(item => item.type === 'activity')) {
          turn.durationMs = Math.round(performance.now() - started)
        }
        if (turn.activityTitle) turn.activityTitle = null
        if (turn.status === 'failed') turn.error = error
        job.steer = undefined
        const last = transcript.findLast(i => i.type === 'user' || i.type === 'message')
        if (!options.dialog || turn.status !== 'completed' || last?.id !== job.question?.itemId) job.question = undefined
        turn.steerable = false
        turn.steerImages = false
        for (const q of job.pending.values()) q.reply({ accept: false, answers: {} })
        active.delete(entry.id)
        if (runningChats.delete(entry.id)) activityChanged()
        flush(true, !!job.replacing)
        done.resolve()
        if (origin && active.size) dispatch(entry.project)
      },
    }
    signal.addEventListener('abort', () => {
      options.progress?.stop()
      options.dialog?.update()
      options.workflowApproval?.(turn.id)
      if (turn.status === 'queued') job.finish()
    }, { once: true })
    const sink: TurnSink = {
      signal,
      setAutoReview(enable) {
        const { autoMode } = options
        if ((!options.dialog && !options.workflowApproval) || !running() || permissionsChanged || !autoMode ||
            options.policy === 'auto' || options.policy === 'full-access') return
        autoReview = async () => {
          if (permissionsChanged || !running()) throw new Error('权限已变化')
          await enable()
          if (!running() || permissionsChanged) throw new Error('轮次或权限已变化')
          // The reviewer changed live. Keep this turn's original sandbox and discovery scope.
          if (!origin) store.channelMode(entry.id, autoMode)
          sessionGrants.delete(entry.id)
          job.revokeChannelPermissions()
        }
      },
      setSteer(send, supportsImages) {
        if (!running() || origin || options.direct) return
        turn.steerable = !!send
        turn.steerImages = !!send && !!supportsImages
        job.steer = send && (async ({ text, images, files, responses }) => {
          if (!running() || sending) throw new HttpError(409, 'BUSY', '请等待当前消息发送完成')
          const question = job.question
          const position = items.size
          const sentAt = Date.now()
          sending = true
          try {
            await send(filePrompt(text, files), images)
            if (!running()) throw new Error('Turn ended')
          } catch {
            throw new HttpError(409, 'STEER_FAILED', '未能确认补充消息已送达，请核对当前对话后重试')
          } finally { sending = false }
          if (job.question === question) job.question = undefined
          // A provider may deliver its answer in the same read as the steer
          // acknowledgement. Commit the message at its submission position.
          const later = items.size === position ? [] : [...items].slice(position)
          const itemId = randomUUID()
          if (images.length) store.attachImages(turn.id, images, itemId)
          sink.item({ type: 'user', id: itemId, text, responses, files, sentAt })
          for (const [id, item] of later) {
            items.delete(id)
            items.set(id, item)
          }
          flush(true, images.length > 0)
        })
        if (send) flush()
      },
      changes(files) {
        if (turn.status === 'running') changes = files
      },
      session(id) {
        if (!running()) return
        store.session(entry.id, id, options.recordPosition ? turn.id : undefined, job.replacing)
        job.replacing = undefined
      },
      reverted() {
        if (turn.status !== 'running' || !job.replacing) throw new Error('编辑已失效')
        store.reverted(entry.id)
      },
      activityTitle(title) {
        if (!running() || turn.activityTitle === title) return
        turn.activityTitle = title
        timer ??= setTimeout(flush, 80)
      },
      item(item, details) {
        if (turn.status !== 'running') return
        const previous = items.get(item.id)
        // An interrupted provider may still report how an existing tool stopped.
        if (signal.aborted && (item.type !== 'activity' || previous?.status !== 'inProgress')) return
        // SSE clients merge turn fields. Clear the live heading explicitly at a message boundary.
        if (turn.activityTitle && item.type !== 'activity') turn.activityTitle = null
        if (item.type === 'message' && item.text || item.type === 'user') {
          const changed = item.text !== previous?.text
          if (changed) messageAt = Date.now()
          // Completion can repeat the final delta. Keep the time of the last text change.
          if (item.type === 'message') item = { ...item, sentAt: changed ? messageAt : previous?.sentAt }
        }
        if (details && (item.tool || item.action?.type === 'generate' && item.status === 'completed')) {
          pendingDetails.set(item.id, { ...pendingDetails.get(item.id), ...storeDetails(details, blobs()) })
        }
        if (item.tool) {
          const version = previous?.tool?.detailsVersion
          const detailsVersion = details ? (version ?? 0) + 1 : version
          item = { ...item, tool: { ...item.tool, detailsVersion } }
        }
        items.set(item.id, item)
        if (item.type === 'message' && item.phase === 'commentary' && item.status === 'completed' &&
            previous?.status !== 'completed' && !item.questions?.length) options.progress?.commentary(item.text)
        // A provider may replay the same question at completion, even after a reply.
        if ((job.steer || options.dialog) && item.type === 'message' && item.questions?.length && !previous?.questions) {
          job.question = { id: randomUUID(), async: true, itemId: item.id, questions: item.questions,
            title: '需要你的回答', detail: '' }
          return flush(true)
        }
        // Show the first text immediately. Keep batching the rest so a fast
        // model doesn't serialize the entire turn and write SQLite per token.
        if (!sending && item.type === 'message' && item.text && !previous?.text) return flush()
        timer ??= setTimeout(flush, 80)
      },
      ask({ session, command, toolInput, ...value }, requestSignal) {
        const cancelled = AbortSignal.any([signal, requestSignal])
        // Answer only the single operation. Never synthesize input, a reusable
        // grant or an approval that the provider does not support.
        if (options.policy === 'full-access' && !value.questions) {
          const accept = running() && !cancelled.aborted && value.once !== false &&
            (value.kind !== 'command' || !!command) && (command === undefined || !blockedCommand(command)) &&
            !blockedToolCommand(toolInput)
          return Promise.resolve({ accept, answers: {} })
        }
        return new Promise(resolve => {
          const id = randomUUID()
          const grant = !permissionsChanged && !value.questions && session?.key && session.hint ? session : undefined
          const decline = () => reply({ accept: false, answers: {} })
          function reply(answer: Answer) {
            cancelled.removeEventListener('abort', decline)
            if (job.pending.delete(id) && turn.status === 'running') {
              if (grant && !permissionsChanged && answer.accept && answer.scope === 'session') {
                const saved = sessionGrants.get(entry.id) ?? { provider: entry.provider, project: entry.project, keys: new Set<string>() }
                saved.keys.add(grant.key)
                sessionGrants.set(entry.id, saved)
              }
              flush(true)
            }
            resolve(answer)
          }
          if (cancelled.aborted || !running()) return decline()
          if (grant && sessionGrants.get(entry.id)?.keys.has(grant.key)) {
            return resolve({ accept: true, scope: 'session', answers: {} })
          }
          cancelled.addEventListener('abort', decline, { once: true })
          job.pending.set(id, { request: { ...value, id, sessionHint: origin && grant ? '仅本次节点调用，' + grant.hint : grant?.hint }, reply })
          flush(true)
        })
      },
    }

    active.set(entry.id, job)
    options.dialog?.update()
    send('refresh', { started: entry.id })
    if (origin) dispatch(entry.project)
    else job.launch()
    return job
  }

  return { active, enqueue, dispatchQueued, stopTurns, grants, runningChats }
}
