/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../packages/agent/src/provider.ts'
import { activity } from '../packages/agent-codex/src/events.ts'
// @ts-expect-error The browser projection is a plain JS module.
import { activityRuns, describeActivity, groupSummary } from '../plugins/flowx-agent/client.modules/activity-summary.js'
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

test('activity summaries count distinct paths and preserve integration and title boundaries', () => {
  const edit = (id: string, paths: string[]) => activity({ type: 'fileChange', id, status: 'completed',
    changes: paths.map(path => ({ path, kind: { type: 'update' }, diff: '' })) })!
  const lookup = (id: string, appName: string, actionName: string) => {
    const request = { type: 'mcpToolCall', id, server: 'apps', tool: 'lookup' }
    const started = activity({ ...request, status: 'inProgress', appContext: { appName, actionName } })
    return activity({ ...request, status: 'completed' }, undefined, started)!
  }
  const items = [
    command('cmd', 'pwd'), edit('patch', ['a', 'b', 'c']), edit('more', ['a']),
    lookup('1', 'Tasks', '查询'), lookup('2', 'Tasks', '查询'), lookup('3', 'Docs', '查询'),
    lookup('4', 'Docs', '阅读'), lookup('5', 'Docs', '查询'),
  ]
  const rows = items.map(item => describeActivity(item, false, false))
  assert.deepEqual(groupSummary(rows), {
    glyph: 'integration', text: '已使用 Tasks和Docs 集成已编辑3 个文件已运行一条命令', failed: 0,
  })
  assert.deepEqual(activityRuns(rows, new Set()).map(({ rows }: { rows: unknown[] }) => rows.length), [1, 1, 1, 2, 1, 1, 1])
})

test('Codex exploration, patches, commands and web actions use the same categories in rows and summaries', () => {
  const from = (source: object) => describeActivity(activity({ id: 'event', status: 'completed', ...source }), false, false)
  const exec = (type: string, path: string, query?: string) => from({
    type: 'commandExecution', command: type, cwd: '/repo', commandActions: [{ type, path, query }], exitCode: 0,
  })
  const web = (action: object) => from({ type: 'webSearch', query: 'fallback', action })
  const curl = (args: string, exitCode = 0) => from({ type: 'commandExecution', command: 'curl ' + args, exitCode })
  const patch = (type: string, status = 'completed') => from({ type: 'fileChange', status,
    changes: [{ path: 'src/main.ts', kind: { type }, diff: '' }] })
  const skill = exec('read', '.agents/skills/flow-test/SKILL.md')
  const plugins = exec('read', '/plugins/cache/test/server/1/skills/review/SKILL.md')
  const internal = exec('read', '.codex/skills/.system/internal-knowledge/SKILL.md')
  const book = exec('read', 'docs/SKILL.md')
  const search = exec('search', 'src/modules', 'command')
  const list = exec('listFiles', 'src/components')
  assert.deepEqual([skill.glyph, skill.target, plugins.target, internal.glyph, book.glyph],
    ['tool', 'Flow Test 技能', 'Review 技能', 'knowledge', 'book'])
  assert.equal(search.label, '已在 src/modules 中搜索“command”')
  assert.equal(search.heading, '正在搜索 modules 文件夹中的文件')
  assert.equal(list.heading, '正在列出 components 文件夹中的文件')
  assert.equal(patch('add').label, '已创建 ')
  assert.equal(patch('delete').label, '已删除 ')
  const page = web({ type: 'findInPage', pattern: 'plugin', url: 'https://example.org' })
  assert.equal(page.target, "：'plugin' in https://example.org")
  assert.equal(web({ type: 'openPage', url: 'https://example.org' }).target, '：https://example.org')
  assert.equal(web({ type: 'search', queries: ['site:www.example.org foo', 'bar'] }).target, '：foo | example.org ...')
  const url = 'https://example.org'
  const fetch = curl('-s ' + url)
  assert.deepEqual([page.glyph, fetch.glyph, list.glyph, patch('update').glyph], ['search', 'web', 'folder', 'rename'])
  for (const args of ['http://localhost:8000', 'http://127.0.0.1', '-X POST ' + url, '--json {} ' + url, '-d data ' + url]) {
    assert.equal(curl(args).category, 'command')
  }
  assert.deepEqual(groupSummary([list, page, fetch, curl(url, 2), patch('add', 'declined'), search, patch('update'),
    book, exec('read', '/repo/docs/SKILL.md'), plugins, skill, internal, skill]), {
    glyph: 'tool', failed: 2,
    text: '已加载3 个工具已编辑一个文件已停止创建一个文件已读取一个文件已搜索文件 1 次已列出文件 1 次已运行一条命令已搜索网页 2 次',
  })
})

test('Codex surfaces use only public names and do not combine separate computer actions', () => {
  function surface(server: string, data?: object) {
    const item = { id: 'call', type: 'mcpToolCall', server, tool: 'js', status: 'completed' }
    const first = activity({ ...item, arguments: { title: '检查页面', code: 'private' },
      result: { _meta: { 'codex/toolSurface': data, private: true } } })
    const last = activity(item, undefined, first)!
    assert.doesNotMatch(JSON.stringify(last), /private|_meta/)
    return describeActivity(last, false, false)
  }
  const browser = surface('cua_repl', { kind: 'browserUse', backend: 'iab' })
  const chrome = surface('node_repl', { kind: 'browserUse', backend: 'chrome' })
  const app = surface('cua_repl', { kind: 'computerUse', app: { kind: 'displayName', displayName: 'Notes' } })
  const node = surface('node_repl')
  const computer = surface('cua_repl')
  assert.equal(browser.label, '检查页面')
  assert.deepEqual([browser.glyph, chrome.source, app.glyph, node.glyph, computer.glyph],
    ['browser', 'Chrome', 'desktop', 'terminal', 'desktop'])
  assert.equal(surface('third_party', { kind: 'browserUse', backend: 'iab' }).source, 'Third Party')
  assert.equal(groupSummary([browser, app, node, computer]).text, '已使用 浏览器和Notes已运行2 条命令')
  assert.equal(activityRuns([browser, browser, app, app], new Set()).length, 4)
})

test('named Codex actions retain distinct variants and standalone events omit private data', () => {
  const native = (tool: string, args: object, namespace = 'codex_app') => describeActivity(activity({
    id: tool, type: 'dynamicToolCall', namespace, tool, arguments: args, status: 'completed',
  }), false, false)
  const view = native('automation_update', { mode: 'view', id: 'private' })
  const change = native('automation_update', { mode: 'update' })
  const open = native('open_in_codex', { target: { type: 'terminal' } })
  assert.equal(open.glyph, 'terminal')
  assert.equal(native('list_projects', {}, 'another').label, 'List projects')
  assert.deepEqual(groupSummary([view, view, change, open]), {
    glyph: 'clock', text: '已查看自动化已更新自动化已打开终端', failed: 0,
  })
  const agent = activity({ id: 'agent', type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: 'private',
    receiverThreadIds: ['private'], status: 'inProgress' })!
  const image = activity({ id: 'image', type: 'imageGeneration', status: 'in_progress', result: 'private' })!
  assert.equal(describeActivity(agent, true, false).label, '正在启动 1 个子智能体')
  assert.equal(describeActivity(image, true, false).label, '正在生成图像')
  assert.doesNotMatch(JSON.stringify([view, agent, image]), /private/)
})

test('only successful, identical shell executions in one working directory form a run', () => {
  const run = (cwd: string, id: string, exitCode = 0) => describeActivity(activity({
    id, type: 'commandExecution', command: 'pnpm test', cwd, exitCode, status: 'completed',
  }), false, false)
  const rows = [run('/repo', 'a'), run('/repo', 'b'), run('/other', 'c'), run('/other', 'd', 1), run('/other', 'e')]
  assert.equal(groupSummary(rows).text, '已运行5 条命令')
  assert.deepEqual(activityRuns(rows, new Set()).map(({ rows }: { rows: Item[] }) => rows.length), [2, 1, 1, 1])
  assert.equal(activityRuns(rows, new Set(['b'])).length, 5)
})

test('Agent renders the same integration, read and command groups live and in completed history', async t => {
  const restore = installDom(undefined, true)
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
  assert.ok(headers.every(button => button.getAttribute('aria-expanded') === 'false'))
  assert.equal(find('.ag-process .ag-activity-list'), null)
  headers[0].click()
  await get('.ag-count')
  assert.equal(headers[1].getAttribute('aria-expanded'), 'false')
  const calls = checkList(history)[3]
  assert.equal(calls.getAttribute('aria-expanded'), 'false')
  calls.click()
  const second = await get('[aria-label="第 2 次调用 · node:js"]')
  assert.equal(second.getAttribute('aria-expanded'), 'false')
  assert.equal(find('.ag-panel'), null)
  assert.deepEqual(requests, [])
  second.click()
  assert.equal((await get('pre[aria-label="返回结果"]')).textContent, 'result js')
  assert.deepEqual(requests, ['js'])
  calls.click()
  await waitFor(() => !second.isConnected)
  calls.click()
  assert.equal((await get('[aria-label="第 2 次调用 · node:js"]')).getAttribute('aria-expanded'), 'false')
  assert.equal(find('.ag-panel'), null)
  headers[1].click()
  await waitFor(() => headers[1].getAttribute('aria-expanded') === 'true')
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

  // Reuse the same live group while the owner changes. Only the current
  // operation animates, even if a previous notification is still in flight.
  const read = { ...command('first', 'cat a', ['a']), status: 'inProgress' }
  const search = { ...read, id: 'search', action: { type: 'search' as const, target: 'abc' } }
  const motion = (name: string) => get('.ag-group-toggle [data-motion="' + name + '"]')
  stream.update([read])
  await motion('reading')
  stream.update([read, search])
  await motion('search')
  const header = find('.ag-group-toggle')!
  assert.equal(header.textContent, '正在搜索 abc')
  header.click()
  await get('.ag-activity-row.active')
  assert.equal(document.querySelectorAll('[data-motion]').length, 1)
  assert.equal(document.querySelectorAll('.ag-messages .ag-shimmer').length, 1)
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  document.dispatchEvent(new window.Event('visibilitychange'))
  await waitFor(() => !find('[data-motion]'))
  Reflect.deleteProperty(document, 'hidden')
  document.dispatchEvent(new window.Event('visibilitychange'))
  await motion('search')
  stream.update([read, search, intro])
  await get('.ag-working')
  assert.ok(!find('[data-motion]'))
  const compact = activity({ id: 'compact', type: 'contextCompaction', status: 'completed' })!
  const one = command('one', 'pwd')
  const two = command('two', 'pwd')
  stream.update([one, compact, { ...two, status: 'inProgress' }])
  await motion('code-thinking')
  assert.equal(document.querySelectorAll('.ag-group-toggle').length, 2)
  assert.ok(find('.ag-live-work')!.textContent!.includes('上下文已压缩'))
  stream.update([one, two])
  await get('.ag-group-toggle[aria-label="已运行2 条命令"]')
  assert.ok(!find('[data-motion]'))
  find('.ag-group-toggle')!.click()
  ;(await get('[aria-label="已运行 pwd · 2 次运行"]')).click()
  ;(await get('[aria-label="第 2 次运行 · pwd"]')).click()
  assert.equal((await get('.ag-command')).textContent, '$ pwd')
  stream.update([one, two, final], 'completed')
  await get('.ag-steps')
  assert.ok(!find('[data-motion]'))
})
