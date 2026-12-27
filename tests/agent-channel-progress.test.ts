import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { AgentChannel, Prompt, TurnSink } from '../packages/agent/src/provider.ts'
import { transcript } from '../packages/agent-codex/src/events.ts'
import { hostFor } from './host-helpers.ts'

async function fixture(t: TestContext) {
  const { host: { ctx }, url } = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-agent'] })
  const project = ctx.agents.channelProjects()[0].id
  const provider = 'progress-test'
  const jobs = new Map<string, { sink: TurnSink; input: Prompt; finish(): void; fail(): void }>()
  ctx.plugin({ name: provider, inject: ['agents'], apply(api) {
    api.agents.register({ id: provider, name: 'Test', history: 'messages', modes: [{ id: 'ask', name: 'Ask' }],
      async models() { return [] },
      async run(input, sink) {
        const done = Promise.withResolvers<void>()
        jobs.set(input.text, { sink, input, finish: () => done.resolve(), fail: () => done.reject(new Error('private error')) })
        sink.signal.addEventListener('abort', () => done.resolve(), { once: true })
        await done.promise
        sink.item({ id: 'final', type: 'message', phase: 'final_answer', text: '已完成任务' })
      },
    })
  } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  async function tick(ms: number) {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  function connect(name: string, options: Partial<AgentChannel> = {}) {
    const chat = ctx.agents.prepareChannel({ name, title: name, project, provider })()
    const binding = new AbortController()
    const sent: string[] = []
    const channel = ctx.agents.attachChannel(chat, binding.signal, {
      async send(text) { sent.push(text); return [String(sent.length)] }, ...options,
    })
    return { chat, binding, sent, channel, receive: (text: string) => channel.receive({ id: text, text }) }
  }
  const post = async (path: string, body: object) => {
    const response = await url('/api/agent' + path, { method: 'POST', headers: { 'x-flowx-agent': '1' }, body })
    assert.equal(response.status, 200)
    return response.json()
  }
  const start = (chat: string, text: string, direct = false) => post('/turns', { project, provider, chat, text, direct })
  const state = async (chat: string) => (await url('/api/agent/chats/' + chat)).json()
  return { connect, jobs, tick, start, post, state }
}

test('linked progress samples the latest plan and activities, never streams private details or enters history', async t => {
  const { connect, tick, jobs, state } = await fixture(t)
  const tg = connect('Telegram')
  const wx = connect('微信')
  const turns = [tg.receive('weather'), wx.receive('plugin')]
  await tick(0)
  const { sink } = jobs.get('weather')!
  const { record } = transcript(sink, {
    name: 'flowx_runtime', labels: { flowx_call: '执行 Flowx 操作' }, writes: [], url: '', headers: {},
  })
  record({ method: 'turn/plan/updated', params: { plan: [
    { status: 'completed', step: 'private name' }, { status: 'inProgress', step: '/secret/path' },
  ] } })
  const item = { id: 'tool', type: 'mcpToolCall', server: 'flowx_runtime', tool: 'flowx_call',
    arguments: { id: 'action:workflow.validate', args: { token: 'private' } } }
  record({ method: 'item/started', params: { item } })
  sink.item({ id: 'comment', type: 'message', phase: 'commentary', text: 'private commentary' })
  jobs.get('plugin')!.sink.item({ id: 'read', type: 'activity', status: 'completed', text: 'private command',
    action: { type: 'read', path: '/private' }, detail: 'private output' })
  await tick(9999)
  assert.equal(tg.sent.length + wx.sent.length, 0)
  await tick(1)
  assert.deepEqual(tg.sent, ['进度 · 计划已完成 1/2 步，正在校验工作流。'])
  assert.deepEqual(wx.sent, ['进度 · 已完成 1 项操作，最近一步是阅读文件。'])
  await tick(30_000)
  assert.equal(tg.sent.length, 1)
  record({ method: 'item/completed', params: { item } })
  sink.item({ id: 'save', type: 'activity', status: 'inProgress', text: 'private',
    tool: { name: 'flowx_call', input: 'action:workflow.create' } })
  await tick(29_999)
  assert.equal(tg.sent.length, 1)
  await tick(1)
  assert.equal(tg.sent[1], '进度 · 计划已完成 1/2 步，正在创建工作流。')
  assert.equal(wx.sent.length, 1)
  for (const job of jobs.values()) job.finish()
  await Promise.all(turns)
  await tick(90_000)
  assert.deepEqual(tg.sent.slice(2), ['已完成任务'])
  assert.deepEqual(wx.sent.slice(1), ['已完成任务'])
  assert.doesNotMatch(JSON.stringify(await state(tg.chat)), /进度 ·/)
  const next = tg.receive('short')
  await tick(1)
  assert.doesNotMatch(JSON.stringify(jobs.get('short')!.input.history), /进度 ·/)
  jobs.get('short')!.finish()
  await next
  await tick(60_000)
  assert.deepEqual(tg.sent.slice(3), ['已完成任务'])
})

test('approvals and async questions suspend progress and restart the quiet period after a reply', async t => {
  const { connect, jobs, tick } = await fixture(t)
  const { receive, sent } = connect('微信')
  const turn = receive('task')
  await tick(9000)
  const { sink, finish } = jobs.get('task')!
  const approval = sink.ask({ title: '允许执行？', detail: 'private' }, sink.signal)
  await tick(90_000)
  assert.equal(sent.length, 1)
  assert.match(sent[0], /需要确认/)
  await receive('允许此次')
  assert.equal((await approval).accept, true)
  await tick(9999)
  assert.equal(sent.length, 1)
  await tick(1)
  assert.equal(sent[1], '进度 · 已收到请求，正在等待 Agent 响应。')
  sink.setSteer!(async () => {})
  sink.item({ id: 'q', type: 'message', text: '哪个城市？', questions: [{ id: 'city', text: '哪个城市？' }] })
  await tick(60_000)
  assert.equal(sent.length, 3)
  assert.match(sent[2], /哪个城市/)
  await receive('成都')
  await tick(0)
  await tick(9999)
  assert.equal(sent.length, 3)
  await tick(1)
  assert.match(sent[3], /^进度/)
  finish()
  await turn
  assert.deepEqual(sent.slice(4), ['已完成任务'])
})

test('progress delivery can fail or hang without blocking a reply, an interrupt or disconnect', async t => {
  const { connect, jobs, tick, start, post, state } = await fixture(t)
  const reports: AbortSignal[] = []
  const messages: string[] = []
  const tg = connect('Telegram', { async send(text, signal) {
    if (!text.startsWith('进度')) { messages.push(text); return }
    reports.push(signal)
    if (reports.length === 1) throw new Error('offline')
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  } })
  const first = tg.receive('first')
  await tick(10_000)
  jobs.get('first')!.finish()
  await first
  assert.equal((await state(tg.chat)).turns[0].error, null)
  const second = tg.receive('second')
  await tick(10_000)
  jobs.get('second')!.finish()
  await second
  assert.equal(reports[1].aborted, true)
  const { turn } = await start(tg.chat, 'local')
  await tick(10_000)
  assert.equal(reports.length, 3)
  await post('/chats/' + tg.chat + '/interrupt', { turn })
  assert.equal(reports[2].aborted, true)
  const fourth = tg.receive('fourth')
  await tick(10_000)
  tg.binding.abort()
  await fourth
  assert.equal(reports[3].aborted, true)
  await tick(90_000)
  assert.equal(reports.length, 4)
  assert.deepEqual(messages, ['已完成任务', '已完成任务'])
})

test('direct delivery, local-only turns and failed requests do not send late progress', async t => {
  const { connect, jobs, tick, start } = await fixture(t)
  const wx = connect('微信', { sendBlocked: () => '暂不可发' })
  const tg = connect('Telegram')
  await start(wx.chat, 'blocked')
  await start(tg.chat, '原文', true)
  await tick(30_000)
  assert.deepEqual(wx.sent, [])
  assert.deepEqual(tg.sent, ['原文'])
  jobs.get('blocked')!.finish()
  const failed = tg.receive('fail')
  await tick(9000)
  jobs.get('fail')!.fail()
  await failed
  await tick(120_000)
  assert.equal(tg.sent.length, 2)
  assert.match(tg.sent[1], /未能完成回复/)
})
