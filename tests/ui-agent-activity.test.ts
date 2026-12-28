/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../packages/agent/src/provider.ts'
import { activity } from '../packages/agent-codex/src/events.ts'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

const runtime = { name: 'flowx_runtime', labels: { flowx_read: '读取 Flowx 资料', flowx_call: '执行 Flowx 操作' },
  url: '', headers: {}, writes: [] }
function call(id: string, target: string, status = 'completed') {
  const item = activity({ id, status, type: 'mcpToolCall', server: runtime.name,
    tool: target.startsWith('action:') ? 'flowx_call' : 'flowx_read', arguments: { id: target } }, runtime)!
  item.tool!.detailsVersion = 1
  return item
}

function command(id: string, text: string, paths: string[] = [], exitCode = 0) {
  return activity({ id, type: 'commandExecution', command: '/bin/zsh -lc "' + text + '"',
    commandActions: paths.map(path => ({ type: 'read', path, name: path.split('/').at(-1) })),
    exitCode, status: exitCode ? 'failed' : 'completed' })!
}

test('Agent renders the same integration, read and command groups live and in completed history', async t => {
  const restore = installDom()
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: 'p', title: '审查通知', mode: 'ask', provider: 'codex' }
  const turn = { id: 't', chat: chat.id, input: { text: '更新通知' }, status: 'running' }
  const intro: Item = { id: 'intro', type: 'message', phase: 'commentary', text: '先看工作流。' }
  const final: Item = { id: 'final', type: 'message', phase: 'final_answer', text: '完成。' }
  const first = { ...call('skill', 'skill:workflow-development'),
    activityLabel: { summary: '读取现有工作流定义', past: '已读取现有工作流定义' } }
  const items = [
    intro, first, command('read', 'cat docs/rules.md', ['docs/rules.md']), call('get', 'action:workflow.get'),
    call('send', 'node:telegram.send'), call('js', 'node:js'), call('runs', 'runs'), call('update', 'schema:update'),
    call('recent', 'action:run.recent'), command('failed', 'rg reviews && rg pending', [], 1),
    call('inspect', 'action:run.inspect'), command('one', 'rg first'), command('two', 'rg second'),
    command('chain', 'cat a && cat b && cat c | head; cat d', ['a', 'b', 'c', 'd']), command('last', 'head -40 a'),
  ]
  const requests: string[] = []
  let stream!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); stream = this }
    close() {}
    update(items: Item[], status = 'running') {
      this.dispatchEvent(new window.MessageEvent('turn', {
        data: JSON.stringify({ turn: { ...turn, status, items }, requests: [] }),
      }))
    }
  }
  Object.assign(window, { EventSource: Stream })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] })
    if (url === '/api/agent/models/codex') return Response.json([])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [{ ...turn, items }], requests: [] })
    if (url === '/api/agent/chats/c/tool-details') {
      const { item } = JSON.parse(String(init.body))
      requests.push(item)
      return Response.json({ arguments: item, result: 'result ' + item })
    }
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(20); restore() })
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (s: string) => document.querySelector<HTMLElement>(s)
  const get = (s: string) => waitFor(() => find(s), s)
  const rows = (group: Element) => [...group.querySelectorAll<HTMLElement>('.ag-activity-row')]
  const icon = (button: Element) => button.querySelector('svg:first-child path')!.getAttribute('d')
  const description = '已使用 Flowx Runtime 集成已读取一个文件已运行5 条命令'
  function checkList(group: Element) {
    const buttons = rows(group)
    assert.deepEqual(buttons.map(button => button.textContent), [
      'Flowx read', '已读取 rules.md', 'Flowx call', 'Flowx read · 4 次调用', 'Flowx call',
      '命令执行失败（/bin/zsh -lc "rg reviews && rg pending"）', 'Flowx call',
      '已运行 rg first', '已运行 rg second', '已运行 /bin/zsh -lc "cat a && cat b && cat c | head; cat d"', '已运行 head -40 a',
    ])
    assert.equal(icon(group.querySelector('.ag-group-toggle')!), icon(buttons[0]))
    for (const i of [2, 3, 4, 6]) assert.equal(icon(buttons[i]), icon(buttons[0]))
    assert.equal(icon(buttons[5]), icon(buttons[9]))
    assert.equal(new Set([0, 1, 5].map(i => icon(buttons[i]))).size, 3)
    return buttons
  }
  const toggle = await get('.ag-group-toggle')
  assert.equal(toggle.textContent, description)
  assert.match(toggle.title, /读取现有工作流定义.*1 项未成功/)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  toggle.click()
  await get('.ag-count')
  const live = checkList(find('.ag-activity-group')!)
  live[5].click()
  assert.equal((await get('.ag-panel footer')).textContent, '退出代码 1')
  assert.deepEqual(requests, [])

  // No generated label for the next group. It must still have a description.
  const following = [{ ...intro, id: 'more' }, command('quoted', "cat 'a||b' && cat b", ['a||b', 'b']),
    command('again', 'cat b', ['b']), command('or', 'cat a || cat b', ['a', 'b'])]
  stream.update([...items, ...following, final], 'completed')
  const steps = await get('.ag-steps')
  assert.equal(steps.title, '已执行 17 项操作')
  steps.click()
  const history = await get('.ag-history-group')
  const headers = [...document.querySelectorAll<HTMLElement>('.ag-history-group .ag-group-toggle')]
  assert.deepEqual(headers.map(el => el.textContent), [description, '已读取2 个文件已运行一条命令'])
  const calls = checkList(history)[3]
  calls.click()
  const second = await get('[aria-label="第 2 次调用 · node:js"]')
  assert.deepEqual(requests, [])
  second.click()
  assert.equal((await get('pre[aria-label="返回结果"]')).textContent, 'result js')
  assert.deepEqual(requests, ['js'])
  headers[0].click()
  await waitFor(() => !rows(history).length)
  assert.equal(headers[1].getAttribute('aria-expanded'), 'true')
  headers[0].click()
  await get('.ag-count')
  checkList(history)
  assert.deepEqual(requests, ['js'])

  // A call can become eligible for merging while its arguments are open.
  const a = call('a', 'node:a')
  const b = call('b', 'node:b', 'inProgress')
  stream.update([a, b])
  const active = await get('.ag-activity-group .ag-group-toggle')
  active.click()
  const inspecting = await get('.ag-activity-row.active')
  inspecting.focus()
  inspecting.click()
  const args = await get('pre[aria-label="调用参数"]')
  args.scrollTop = 32
  const done = { ...b, status: 'completed', tool: { ...b.tool!, detailsVersion: 2 } }
  stream.update([a, done, call('c', 'node:c'), call('d', 'node:d', 'failed'), call('e', 'node:e')])
  await waitFor(() => requests.length === 3)
  assert.equal(document.activeElement, inspecting)
  assert.equal(find('pre[aria-label="调用参数"]'), args)
  assert.equal(args.scrollTop, 32)
  assert.deepEqual(requests, ['js', 'b', 'b'])
  assert.equal(rows(find('.ag-activity-group')!).length, 5)
  active.click()
  await waitFor(() => !find('.ag-activity-row'))
  active.click()
  assert.equal((await get('.ag-count')).textContent, ' · 3 次调用')
  assert.equal(rows(find('.ag-activity-group')!).length, 3)
  assert.equal(find('.ag-result')?.textContent, '失败')
})
