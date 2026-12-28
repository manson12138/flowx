/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('Agent smooths only live prose, keeps Markdown and scrolling stable, and cancels pending frames', async t => {
  const restore = installDom()
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '流式回复', mode: 'ask', provider: 'codex' }
  const turn = { id: 't', chat: chat.id, status: 'running', input: { text: '提问', images: [] }, steerable: true }
  const answer = (text: string) => ({ id: 'a', type: 'message', text, phase: 'final_answer' })
  const prefix = '已有内容\n\n~~~js\nconst n = 1\n~~~\n\n'
  let snapshot = prefix
  let stream!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); stream = this }
    close() {}
    emit(text: string, status = 'running') {
      const data = JSON.stringify({ turn: { ...turn, items: [answer(text)], status }, requests: [] })
      this.dispatchEvent(new window.MessageEvent('turn', { data }))
    }
  }
  let now = 0
  let sequence = 0
  let reduced = false
  const frames = new Map<number, FrameRequestCallback>()
  Object.defineProperty(document, 'hidden', { value: false })
  Object.assign(window, {
    EventSource: Stream,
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
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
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
  stream.emit(chunk)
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
  const latest = await waitFor(() => find('.ag-latest'))
  assert.equal(latest.getAttribute('aria-label'), '回到最新消息')
  const dots = [...latest.querySelectorAll('circle')]
  assert.equal(dots.length, 3)
  const styles = dots.map(dot => window.getComputedStyle(dot))
  assert.ok(styles.every(style => style.animationName === 'ag-latest-bounce' && style.animationIterationCount === 'infinite'))
  assert.deepEqual(styles.map(style => style.animationDelay), ['0s', '0.15s', '0.3s'])
  stream.emit(chunk + '，并且不跳动')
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

  stream.emit('模型修订了回复')
  await waitFor(() => text() === '模型修订了回复')
  assert.equal(frames.size, 0)
  stream.emit('模型修订了回复，还有正在显示的文字')
  await waitFor(() => frames.size)
  snapshot = '模型修订了回复，还有重连时的完整文字'
  stream.dispatchEvent(new window.MessageEvent('hello', { data: '{}' }))
  await waitFor(() => text() === snapshot)
  assert.equal(frames.size, 0)
  reduced = true
  stream.emit(snapshot + '减少动态效果')
  await waitFor(() => text() === snapshot + '减少动态效果')
  assert.equal(frames.size, 0)
  reduced = false
  const final = snapshot + '减少动态效果之后继续生成'
  stream.emit(final)
  await waitFor(() => frames.size)
  stream.emit(final + '，回答结束。', 'completed')
  await waitFor(() => find('.ag-reply-actions > button'))
  assert.equal(text(), final + '，回答结束。')
  assert.equal(frames.size, 0)
  assert.equal(feed.scrollTop, 230)
  assert.equal(find('.ag-latest'), latest)
  assert.equal(latest.querySelector('circle'), null)
  assert.ok(latest.querySelector('path'))
  latest.click()
  await waitFor(() => !find('.ag-latest'))
  assert.equal(feed.scrollTop, feed.scrollHeight)
})
