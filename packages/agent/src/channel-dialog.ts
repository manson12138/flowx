import { safeText } from '@flowx/discovery/privacy'
import type { AgentChannel, Answer, Approval, ChannelMessage, Item } from './provider.ts'
import { answerMessage } from './answers.ts'

export type Request = Omit<Approval, 'session'> & { id: string; sessionHint?: string; async?: boolean }

export interface ChannelPrompt {
  workflow?: string
  turn: string
  request: Request
  reply?(answer: Answer): void | Promise<void>
  autoReview?(): Promise<void>
}

const once = '允许此次'
const reject = '拒绝此次'
const session = '允许此次对话'
const auto = '帮我审批'

function describe({ request, autoReview, workflow }: ChannelPrompt, index: number) {
  const { questions, title, reason, summary, detail, sessionHint } = request
  if (questions?.length) {
    if (questions.some(q => q.secret)) return '此提问含私密输入，请在 Flowx 中回答。请勿在聊天中发送凭据。'
    const q = questions[index]
    const options = q.options?.map((option, i) => (i + 1) + '. ' + option +
      (q.descriptions?.[i] ? ' — ' + q.descriptions[i] : '')) ?? []
    return safeText([questions.length > 1 && '问题 ' + (index + 1) + '/' + questions.length, q.text, ...options,
      options.length ? '回复选项编号、选项文字，或直接输入答案。' : '请直接回复你的答案。'].filter(Boolean).join('\n'))
  }
  const actions = [
    request.once !== false && '「' + once + '」',
    '「' + reject + '」',
    sessionHint && '「' + session + '」' + safeText(sessionHint),
    autoReview && '「' + auto + '」' + (workflow ? '仅本次节点调用的后续操作' : '') + '交由当前 Agent 审核。当前请求仍需单独允许或拒绝',
  ].filter(Boolean)
  // Unstructured tool payloads stay local. Prefer the provider's readable permission summary.
  const command = request.kind === 'command' || request.kind === 'network'
  const info = safeText(request.channelDetail ?? summary ?? (command ? detail : ''))
  // Redaction in a provider-supplied field must never consume the following operation or decisions.
  return [workflow && safeText(workflow), '需要确认 · ' + safeText(title), reason && safeText(reason),
    info && (info.length > 1200 ? info.slice(0, 1200) + '…（完整详情见 Flowx）' : info),
    '请单独回复\n' + actions.join('\n')].filter(Boolean).join('\n')
}

// A private chat has no request IDs in plain-text replies. Expose only the
// front request and bind each answer to the prompt actually sent to this peer.
export function channelDialog(send: AgentChannel['send'], signal: AbortSignal,
  record: (message: string, turn?: string, request?: string) => void,
  followup: (message: ChannelMessage, responses: Item['responses']) => void) {
  // Keep the private conversation and every workflow turn in separate slots.
  // Only the front slot can receive unquoted replies.
  const queue = new Map<string, ChannelPrompt>()
  let current: ChannelPrompt | undefined
  let answers: string[] = []
  let shownAt = 0
  let messageIds: string[] = []
  let delivery: AbortController | undefined
  let switching = false

  function hint(text: string) {
    void send(text, signal).catch(() => {})
  }
  function show(prompt: ChannelPrompt) {
    const controller = delivery = new AbortController()
    shownAt = 0
    messageIds = []
    void send(describe(prompt, answers.length), AbortSignal.any([signal, controller.signal])).then(ids => {
      if (controller.signal.aborted) return
      messageIds = ids || []
      shownAt = performance.timeOrigin + performance.now()
    }).catch(() => {
      // A failed delivery stays actionable locally and must not block other turns.
      if (controller.signal.aborted || signal.aborted) return
      update(undefined, prompt.workflow ? prompt.turn : 'private')
    })
  }
  function update(next?: ChannelPrompt, slot = 'private') {
    if (signal.aborted) return
    if (next) queue.set(slot, next)
    else queue.delete(slot)
    const prompt = queue.values().next().value
    const same = current?.turn === prompt?.turn && current?.request.id === prompt?.request.id
    current = prompt
    if (same) return
    delivery?.abort()
    answers = []
    shownAt = 0
    messageIds = []
    switching = false
    if (prompt) show(prompt)
  }

  function respond(message: ChannelMessage, { queued, approvalOnly }: { queued?: boolean; approvalOnly?: boolean } = {}) {
    const prompt = queued || message.loadImages ? undefined : current
    const text = message.text.trim()
    if (!text || signal.aborted) return false
    const command = text === once || text === session || text === auto || text === reject
    if (approvalOnly && (!command || !prompt || prompt.request.questions?.length)) return false
    if (!command && !prompt?.request.questions?.length) return false
    // Only an explicit quote binds a second-precision Telegram timestamp
    // to this exact prompt. A delayed, unquoted reply must not grant it.
    const wrongQuote = message.replyTo !== undefined && !messageIds.includes(message.replyTo)
    const coarseTime = message.createdAt !== undefined && message.createdAt % 1000 === 0
    const earliest = coarseTime && (!command || message.replyTo !== undefined)
      ? Math.floor(shownAt / 1000) * 1000 : Math.floor(shownAt)
    if (!prompt || !shownAt || wrongQuote || (message.receivedAt !== undefined && message.receivedAt < shownAt) ||
        (message.createdAt !== undefined && message.createdAt < earliest)) {
      if (!command && !wrongQuote && !prompt?.request.questions?.some(q => q.secret)) return false
      message.onAccept?.()
      record(message.id)
      hint('没有可匹配的请求，请核对最新提示。')
      return true
    }
    const { request, turn, reply, autoReview } = prompt
    const { questions } = request
    message.onAccept?.()
    const save = () => record(message.id, turn, request.id)
    if (questions?.length) {
      if (command) {
        save()
        hint('当前正在提问，请回复选项或答案。')
        return true
      }
      if (questions.some(q => q.secret)) {
        save()
        hint('请在 Flowx 中回答私密问题。')
        return true
      }
      const q = questions[answers.length]
      const answer = /^[1-9]\d*$/.test(text) ? q.options?.[Number(text) - 1] ?? text : text
      if (answer.length > 8192) {
        save()
        hint('回答过长，请缩短到 8192 个字符以内。')
        return true
      }
      if (!reply && answers.length + 1 === questions.length) {
        const all = [...answers, answer]
        const result = answerMessage(questions, Object.fromEntries(questions.map((q, i) => [q.id, all[i]])))
        followup({ id: message.id, text: result.text }, result.responses)
        return true
      }
      save()
      answers.push(answer)
      if (answers.length < questions.length) show(prompt)
      else {
        const values = Object.fromEntries(questions.map((q, i) => [q.id, answers[i]]))
        shownAt = 0
        void Promise.resolve(reply!({ accept: true, answers: values })).catch(() => {
          hint('未能确认回答已送达，请核对对话后重试。')
          if (current?.request.id === request.id) {
            answers = []
            show(current)
          }
        })
      }
      return true
    }
    save()
    if (text === reject) {
      reply!({ accept: false, answers: {} })
    } else if (text === auto && autoReview) {
      if (switching) return true
      switching = true
      void autoReview().then(() => {
        hint((prompt.workflow ? '本次节点调用已切换到「帮我审批」。' : '已切换到「帮我审批」。') + (current?.request.id === request.id ? '当前请求仍需单独允许或拒绝。' : ''))
      }, () => hint('未能确认切换，当前请求仍需单独处理。')).finally(() => {
        if (current?.request.id === request.id) switching = false
      })
    } else if (text === once && request.once !== false || text === session && request.sessionHint) {
      reply!({ accept: true, scope: text === once ? 'once' : 'session', answers: {} })
    } else {
      hint('当前请求不支持此操作，请按提示回复。')
    }
    return true
  }
  return { update, respond }
}
