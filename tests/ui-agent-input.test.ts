/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('Agent questions keep edits across updates and accept panel or composer input without interrupting the turn', async t => {
  const restore = installDom()
  let events!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); events = this }
    close() {}
    update(fields: object, requests: unknown[]) {
      this.dispatchEvent(new window.MessageEvent('turn', { data: JSON.stringify({ turn: { ...turn, ...fields }, requests }) }))
    }
  }
  Object.assign(window, { EventSource: Stream })
  const project = { id: 'p', name: 'flowx', cwd: '/work/flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '天气', mode: 'ask', provider: 'fixture' }
  const questions = [{ id: 'city', text: '城市？' }, { id: 'where', text: '渠道？', options: ['微信', '邮件'] }]
  const request = { id: 'ask1', itemId: 'q', async: true, title: '需要你的回答', questions }
  const item = { id: 'q', type: 'message', phase: 'final_answer', text: '城市？\n渠道？', questions }
  const turn = { id: 'one', chat: chat.id, status: 'running', steerable: true, input: { text: '天气', images: [] }, items: [item] }
  const posts: { url: string; data: any }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: chat.provider, name: 'Fixture', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' },
        { id: 'assistant', name: '帮我批准', policy: 'auto' }] }] })
    if (url === '/api/agent/models/fixture') return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [request] })
    if (init.method === 'POST') {
      posts.push({ url, data: JSON.parse(String(init.body)) })
      if (posts.length === 1) return Response.json({ error: { message: '稍后重试' } }, { status: 409 })
      return Response.json({ chat: chat.id })
    }
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector))
  const click = async (selector: string) => (await wait(selector)).click()
  const fill = (input: HTMLElement, value: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const initial = await wait('.ag-questions input')
  const submit = '.ag-questions [type="submit"]'
  const thread = find('.ag-messages')
  const composer = find('.ag-box textarea') as HTMLTextAreaElement
  thread.scrollTop = 241
  assert.ok(find(submit + ':disabled'))
  assert.ok(find('[aria-label="停止"]'))
  assert.equal(find('[aria-label="发送补充消息"]'), null)
  assert.equal(find('.ag-message'), null)
  fill(composer, '草稿')
  await wait('[aria-label="发送补充消息"]')
  assert.equal(find('[aria-label="停止"]'), null)
  fill(initial, '杭州')
  await click(submit + ':enabled')
  await click('.ag-choice')
  await wait('.ag-choice[aria-pressed=true]')
  await click('[aria-label="上一题"]')
  assert.equal((await wait('[aria-label="城市？"]') as HTMLInputElement).value, '杭州')
  await click(submit)
  await wait('.ag-choice[aria-pressed=true]')
  await click('[aria-label="收起问题"]')
  await click('[aria-label="展开问题"]')
  const other = await wait('.ag-questions input')
  fill(other, '自定义渠道')
  await waitFor(() => !find('.ag-choice[aria-pressed=true]'))
  const previousStream = events
  const search = find('.ag-search') as HTMLInputElement
  fill(search, '天气')
  await click('[data-nav=main]')
  assert.equal(other.isConnected, false)
  await click('[data-nav=agent]')
  await waitFor(() => events !== previousStream)
  assert.equal(find('.ag-search'), search)
  assert.equal(search.value, '天气')
  assert.equal(find('.ag-questions input'), other)
  assert.equal((other as HTMLInputElement).value, '自定义渠道')
  assert.equal(composer.value, '草稿')
  assert.equal(find('.ag-messages'), thread)
  events.update({ items: [item, { id: 'tool', type: 'activity', text: '查找' }] }, [request])
  await wait('.ag-group-toggle')
  events.update({}, [{ id: 'review', title: '请确认', detail: '读取文件' }, request])
  await wait('.ag-questions[hidden]')
  events.update({}, [request])
  await wait('.ag-questions:not([hidden])')
  assert.equal(find('.ag-questions input'), other)
  assert.equal(thread.scrollTop, 241)
  await click(submit)
  await wait('.ag-error')
  assert.equal((other as HTMLInputElement).value, '自定义渠道')
  await click(submit + ':enabled')
  assert.deepEqual(posts[1], { url: '/api/agent/chats/c/steer',
    data: { request: 'ask1', turn: 'one', answers: { city: '杭州', where: '自定义渠道' } } })
  const user = { type: 'user', id: 'follow', text: '城市？ 杭州\n渠道？ 自定义渠道',
    responses: [{ question: '城市？', answer: '杭州' }, { question: '渠道？', answer: '自定义渠道' }] }
  events.update({ items: [item, user] }, [])
  await wait('.ag-followup .ag-responses')
  const pairs = Array.from(document.querySelectorAll('.ag-responses > div'), pair =>
    [pair.querySelector('dt')?.textContent, pair.querySelector('dd')?.textContent])
  assert.deepEqual(pairs, [['城市？', '杭州'], ['渠道？', '自定义渠道']])
  assert.ok(find('.ag-steer [aria-label="复制消息"]'))
  assert.equal(thread.scrollTop, 241)
  assert.equal(composer.value, '草稿')
  assert.equal(find('.ag-questions'), null)
  await click('[aria-label$="权限模式"]')
  assert.match((await wait('.ag-mode-info')).textContent!, /本轮保持「由我批准」.*下轮生效/)
  await click('[aria-label="帮我批准"]')
  await waitFor(() => find('[aria-label$="权限模式"]').textContent === '下轮 · 帮我批准')
  assert.equal(composer.value, '草稿')
  assert.equal(thread.scrollTop, 241)
  composer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
  assert.equal(posts.length, 2)
  composer.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await waitFor(() => !composer.value)
  assert.ok(find('[aria-label="停止"]'))
  assert.equal(find('[aria-label="发送补充消息"]'), null)
  assert.deepEqual(posts[2], { url: '/api/agent/chats/c/steer', data: { turn: 'one', text: '草稿' } })
  events.update({ items: [item, user] }, [{ id: 'secret', title: '验证', questions: [{ id: 's', secret: true, text: '输入' }] }])
  fill(await wait('.ag-questions input[type=password]'), 'response')
  await click(submit + ':enabled')
  assert.deepEqual(posts[3], { url: '/api/agent/chats/c/reply', data: { request: 'secret', accept: true, answers: { s: 'response' } } })
  events.update({}, [request])
  fill(await wait('.ag-questions input[type=text]'), '苏州')
  await click(submit + ':enabled')
  await click('.ag-choice')
  events.update({ status: 'completed', steerable: false }, [])
  await wait('[aria-label="发送"]')
  assert.ok(find('.ag-choice[aria-pressed=true]'))
  await waitFor(() => find('[aria-label$="权限模式"]').textContent === '帮我批准')
  await click(submit + ':enabled')
  assert.equal(posts[4].url, '/api/agent/turns')
  assert.equal(posts[4].data.after, 'one')
  assert.equal(posts[4].data.mode, 'assistant')
  assert.deepEqual(posts[4].data.answers, { city: '苏州', where: '微信' })
  events.update({ status: 'completed', input: { text: user.text, responses: user.responses, images: [] },
    items: [{ type: 'user', id: 'plain', text: user.text }] }, [])
  await wait('.ag-user:not(.ag-followup) .ag-responses')
  assert.equal(find('.ag-followup').textContent, user.text)
  assert.equal(find('.ag-followup dl'), null)
  assert.ok(!posts.some(p => p.url.endsWith('/interrupt')))
})
