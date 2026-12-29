/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient, windowStream } from './dom.ts'
import { waitFor } from './helpers.ts'

test('Agent smooths only live prose, keeps Markdown and scrolling stable, and cancels pending frames', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '流式回复', mode: 'ask', provider: 'codex' }
  const turn = { id: 't', chat: chat.id, status: 'running', input: { text: '提问', images: [] }, steerable: true }
  const answer = (text: string) => ({ id: 'a', type: 'message', text, phase: 'final_answer' })
  const prefix = '已有内容\n\n~~~js\nconst n = 1\n~~~\n\n'
  let snapshot = prefix
  const stream = windowStream(t)
  const emit = (text: string, status = 'running') =>
    stream().emit('turn', { turn: { ...turn, items: [answer(text)], status }, requests: [] })
  let now = 0
  let sequence = 0
  let reduced = false
  const frames = new Map<number, FrameRequestCallback>()
  Object.defineProperty(document, 'hidden', { value: false })
  Object.assign(window, {
    requestAnimationFrame(fn: FrameRequestCallback) { frames.set(++sequence, fn); return sequence },
    cancelAnimationFrame(id: number) { frames.delete(id) },
    matchMedia: (query: string) => Object.assign(new window.EventTarget(), { matches: reduced && query.includes('reduced-motion') }),
  })
  t.mock.method(window.performance, 'now', () => now)
  function advance(ms: number) {
    now += ms
    const callbacks = [...frames.values()]
    frames.clear()
    for (const frame of callbacks) frame(now)
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] })
    if (url === '/api/agent/models/codex') return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [{ ...turn, items: [answer(snapshot)] }], requests: [] })
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const code = await waitFor(() => find('.ag-md pre'))
  const feed = find('.ag-messages')
  const text = () => find('.ag-md > p:last-child')?.textContent
  assert.equal(code.textContent, 'const n = 1')
  assert.equal(find('.ag-md p').textContent, '已有内容')
  assert.equal(frames.size, 0)
  code.scrollLeft = 43
  const composer = find('.ag-box textarea')
  composer.focus()
  Object.defineProperty(feed, 'scrollHeight', { get: () => 500 + (text()?.length ?? 0) })
  const emoji = '👩🏽‍💻'
  const chunk = prefix + '**' + emoji + '流畅**地展示文字'
  emit(chunk)
  await waitFor(() => find('.ag-md strong')?.textContent === emoji)
  assert.equal(text(), emoji)
  assert.ok(frames.size)
  advance(38)
  await waitFor(() => text() !== emoji)
  const partial = text()!
  assert.ok((emoji + '流畅地展示文字').startsWith(partial))
  assert.ok(partial.length < (emoji + '流畅地展示文字').length)
  assert.equal(feed.scrollTop, feed.scrollHeight)
  feed.scrollTop = 230
  feed.dispatchEvent(new window.Event('scroll'))
  const latest = await waitFor(() => find('.ag-latest:not([inert])'))
  assert.match(window.getComputedStyle(latest).transition, /opacity/)
  assert.equal(latest.getAttribute('aria-label'), '回到最新消息')
  assert.equal(window.getComputedStyle(latest).bottom, '10px')
  const dots = [...latest.querySelectorAll('circle')]
  assert.equal(dots.length, 3)
  const styles = dots.map(dot => window.getComputedStyle(dot))
  assert.ok(styles.every(style => style.animationName === 'ag-latest-bounce' && style.animationIterationCount === 'infinite'))
  assert.deepEqual(styles.map(style => style.animationDelay), ['0s', '0.15s', '0.3s'])
  emit(chunk + '，并且不跳动')
  await waitFor(() => text()!.length > partial.length)
  assert.ok(text()!.startsWith(partial))
  advance(180)
  await waitFor(() => text() === emoji + '流畅地展示文字，并且不跳动')
  assert.equal(frames.size, 0)
  assert.equal(feed.scrollTop, 230)
  assert.equal(latest.querySelector('circle'), dots[0])
  assert.equal(find('.ag-md pre'), code)
  assert.equal(code.scrollLeft, 43)
  assert.equal(document.activeElement, composer)

  emit('模型修订了回复')
  await waitFor(() => text() === '模型修订了回复')
  assert.equal(frames.size, 0)
  emit('模型修订了回复，还有正在显示的文字')
  await waitFor(() => frames.size)
  snapshot = '模型修订了回复，还有重连时的完整文字'
  stream().emit('hello', {})
  await waitFor(() => text() === snapshot)
  assert.equal(frames.size, 0)
  reduced = true
  emit(snapshot + '减少动态效果')
  await waitFor(() => text() === snapshot + '减少动态效果')
  assert.equal(frames.size, 0)
  reduced = false
  const final = snapshot + '减少动态效果之后继续生成'
  emit(final)
  await waitFor(() => frames.size)
  emit(final + '，回答结束。', 'completed')
  await waitFor(() => find('.ag-reply-actions > button'))
  assert.equal(text(), final + '，回答结束。')
  assert.equal(frames.size, 0)
  assert.equal(feed.scrollTop, 230)
  assert.equal(find('.ag-latest'), latest)
  assert.equal(window.getComputedStyle(latest).bottom, '10px')
  assert.equal(latest.querySelector('circle'), null)
  assert.ok(latest.querySelector('path'))
  latest.click()
  await waitFor(() => latest.hasAttribute('inert'))
  assert.equal(window.getComputedStyle(latest).opacity, '0')
  assert.equal(window.getComputedStyle(latest).pointerEvents, 'none')
  assert.equal(feed.scrollTop, feed.scrollHeight)
  feed.scrollTop = 230
  feed.dispatchEvent(new window.Event('scroll'))
  await waitFor(() => !latest.hasAttribute('inert'))
  assert.equal(find('.ag-latest'), latest)
  assert.equal(window.getComputedStyle(latest).visibility, 'visible')
})

test('Agent cancels superseded sidebar requests and discards their results after leaving the page', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const reads: RequestInit[] = []
  const pending = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/agent') throw Error(url)
    reads.push(init)
    if (reads.length === 3) return Response.json({ projects: [], chats: [], channels: [], providers: [] })
    return pending.promise
  })
  const shell = (await mount(['ui-shell', 'flowx-agent'])).get('shell')
  shell.navigate('agent')
  await waitFor(() => reads.length === 1)
  stream().emit('refresh', {})
  await waitFor(() => reads.length === 2)
  assert.equal(reads[0].signal?.aborted, true)
  assert.equal(reads[1].signal?.aborted, false)
  shell.navigate('main')
  assert.equal(reads[1].signal?.aborted, true)
  pending.reject(new Error('stale sidebar'))
  shell.navigate('agent')
  await waitFor(() => reads.length === 3)
  assert.equal(reads[2].signal?.aborted, false)
  assert.equal(document.body.textContent?.includes('stale sidebar'), false)
})

test('Agent releases superseded history reads on reconnect and page deactivation', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const reads: RequestInit[] = []
  const pending = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [{ id: 'p', name: 'Demo', bindings: {} }],
      chats: [{ id: 'c', project: 'p', title: '阅读历史', provider: 'demo' }], channels: [], providers: [] })
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    if (url === '/api/agent/chats/c') {
      reads.push(init)
      return pending.promise
    }
    throw Error(url)
  })
  const kernel = await mount(['flowx-agent', 'ui-shell', 'flowx-plugins'])
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: 'p', chat: 'c' })
  await waitFor(() => reads.length === 1)
  stream().emit('hello', {})
  await waitFor(() => reads.length === 2)
  assert.equal(reads[0].signal?.aborted, true)
  assert.equal(reads[1].signal?.aborted, false)
  shell.navigate('plugins')
  assert.equal(reads[1].signal?.aborted, true)
  pending.resolve(Response.json({ turns: [], requests: [] }))
})

test('late history keeps the last streamed revision of each turn, including the previous turn finishing', async t => {
  const mount = setupClient(t, { unmountMs: 25 })
  const stream = windowStream(t)
  const snapshot = Promise.withResolvers<Response>()
  const turn = (id: string, text: string) => ({
    id, chat: 'c', status: 'completed', input: { text: '问题' + id, images: [] },
    items: [{ id: 'reply', type: 'message', phase: 'final_answer', text }],
  })
  let reading = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [{ id: 'p', name: '项目', bindings: {} }],
      chats: [{ id: 'c', project: 'p', title: '消息', provider: 'fixture' }], channels: [], providers: [] })
    if (url !== '/api/agent/chats/c') throw Error(url)
    reading = true
    return snapshot.promise
  })
  const kernel = await mount(['flowx-agent', 'ui-shell'])
  kernel.get('shell').navigate('agent', { project: 'p', chat: 'c' })
  await waitFor(() => reading)
  for (const item of [turn('one', '首轮结束'), turn('two', '草稿'), turn('two', '次轮结束')]) {
    stream().emit('turn', { turn: item, requests: [] })
  }
  snapshot.resolve(Response.json({ turns: [turn('one', '过期回复'), turn('two', '草稿')], requests: [] }))
  await waitFor(() => document.body.textContent?.includes('次轮结束'))
  assert.deepEqual(Array.from(document.querySelectorAll('.ag-md'), node => node.textContent), ['首轮结束', '次轮结束'])
})
