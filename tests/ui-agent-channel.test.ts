/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('a removed permission never silently selects the default or prevents choosing it', async t => {
  const restore = installDom()
  Object.assign(window, { EventSource: class extends window.EventTarget { close() {} } })
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '微信', channel: '微信', connected: true, provider: 'fixture', mode: 'missing' }
  const provider = { id: 'fixture', name: 'Fixture', defaultChatMode: 'auto', modes: [
    { id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' }] }
  const requests: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [], channels: [chat], providers: [provider] })
    if (url === '/api/agent/chats/c') return Response.json({ turns: [], requests: [] })
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    requests.push([url, JSON.parse(String(init.body))])
    chat.mode = 'auto'
    return Response.json({ ok: true })
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  kernel.get('shell').navigate('agent', { project: 'p', chat: 'c' })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const mode = await waitFor(() => find('.ag-mode button'))
  assert.equal(mode.textContent, '选择权限')
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  await waitFor(() => find('.ag-send:enabled'))
  find('.ag-send').click()
  await waitFor(() => find('.ag-error')?.textContent?.includes('重新选择权限'))
  mode.click()
  const select = await waitFor(() => find('.ag-mode [aria-label="帮我批准"]'))
  assert.equal(find('.ag-mode [aria-pressed=true]'), null)
  select.click()
  await waitFor(() => mode.textContent === '帮我批准')
  assert.deepEqual(requests, [['/api/agent/chats/c/mode', { previous: 'missing', mode: 'auto' }]])
  assert.equal(input.value, '草稿')
})

test('workflow receipts merge with a loading channel, preserve approval and draft, and link to each run', async t => {
  const restore = installDom()
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  let stream!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); stream = this }
    close() {}
    receipt(message: object) {
      this.dispatchEvent(new window.MessageEvent('workflow-message', { data: JSON.stringify(message) }))
    }
  }
  Object.assign(window, { EventSource: Stream })
  const project = { id: 'p', name: 'flowx', bindings: {} }
  const chat = { id: 'c', project: 'p', title: '微信', channel: '微信', connected: true, provider: 'fixture', mode: 'ask', runningMode: 'ask' }
  const turn = { id: 't', chat: 'c', input: { text: '继续', images: [] }, items: [], status: 'running' }
  const snapshot = Promise.withResolvers<Response>()
  let loading = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [], channels: [chat],
      providers: [{ id: 'fixture', name: 'Test Agent', modes: [{ id: 'ask', name: '由我批准' }, { id: 'auto', name: '帮我批准' },
        { id: 'owner', policy: 'full-access', name: '完全访问', confirmation: '仅限可信任务。' }] }] })
    if (url === '/api/agent/chats/c/mode') {
      assert.deepEqual(JSON.parse(String(init.body)), { previous: 'ask', mode: 'auto' })
      chat.mode = 'auto'
      return Response.json({ ok: true })
    }
    if (url.startsWith('/api/agent/models/')) return Response.json([{ id: 'm', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') { loading = true; return snapshot.promise }
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'c' })
  await waitFor(() => loading)
  const source = { definitionId: 'report', workflowTitle: '天气通知', runId: 'first' }
  const before = { chat: 'c', id: 1, created: Date.now(), direction: 'sent', afterTurn: null,
    text: '早报', imageCount: 0, runs: [source] }
  const incoming = { ...before, id: 2, direction: 'received', afterTurn: 't', text: '已收到' }
  stream.receipt(before)
  stream.receipt(incoming)
  snapshot.resolve(Response.json({ turns: [turn], workflowMessages: [before],
    requests: [{ id: 'r', title: '允许执行？', kind: 'command', detail: 'echo test' }] }))
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const rows = () => [...document.querySelectorAll('.ag-messages article')]
  const request = await waitFor(() => find('.ag-request'))
  assert.match(find('.ag-channel').textContent, /进度和最终回复会同步到微信/)
  assert.deepEqual(rows().map(row => row.querySelector('.ag-user,.ag-literal')?.textContent), ['早报', '继续', '已收到'])
  const thread = find('.ag-messages')
  thread.scrollTop = 142
  const input = find('.ag-box textarea') as HTMLTextAreaElement
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '草稿')
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  const another = { definitionId: 'log', workflowTitle: '归档', runId: 'second' }
  stream.receipt({ ...incoming, runs: [source, another] })
  stream.receipt({ ...before, id: 3, chat: 'other', text: '跨会话' })
  stream.receipt({ ...before, id: 4, afterTurn: 't', text: '<script>test</script>' })
  await waitFor(() => rows().length === 4)
  const mode = find('.ag-mode button')
  mode.click()
  await waitFor(() => find('.ag-mode .ag-popup'))
  assert.match(find('.ag-mode-info').textContent!, /下轮/)
  find('.ag-mode [aria-pressed=false]').click()
  await waitFor(() => mode.textContent === '下轮 · 帮我批准')
  mode.click()
  await waitFor(() => find('.ag-mode-info')?.textContent?.includes('由我批准'))
  find('.ag-mode [aria-label="完全访问"]').click()
  const access = await waitFor(() => find('dialog.ag-access[open]'))
  assert.match(access.textContent!, /Flowx.*下一轮生效.*微信私聊.*数据丢失或泄露/)
  access.dispatchEvent(new window.Event('cancel'))
  await waitFor(() => !find('dialog.ag-access'))
  assert.equal(chat.mode, 'auto')
  assert.equal(thread.scrollTop, 142)
  assert.equal(find('.ag-request'), request)
  assert.equal(input.value, '草稿')
  assert.match(rows()[0].textContent!, /工作流发送 · 天气通知/)
  assert.match(rows()[2].textContent!, /工作流收到 · 归档/)
  assert.equal(rows()[3].querySelector('script'), null)
  assert.match(rows()[3].textContent!, /<script>/)
  assert.doesNotMatch(thread.textContent!, /跨会话/)
  const navigate = t.mock.method(shell, 'navigate', () => {})
  rows()[2].querySelectorAll('button')[1].click()
  assert.deepEqual(navigate.mock.calls[0].arguments, ['main', { definitionId: 'log', runId: 'second' }])
})
