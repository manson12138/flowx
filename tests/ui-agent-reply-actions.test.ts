/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('reply actions read only the answer, stop across chats and branch from the selected image reply', async t => {
  const restore = installDom(undefined, true)
  const project = { id: 'p', name: 'project', bindings: {} }
  const provider = { id: 'other', name: 'Other', modes: [{ id: 'ask', name: '由我批准' }] }
  const chat = { id: 'c', project: project.id, provider: provider.id, mode: 'ask', title: '照片' }
  const chats = [chat]
  const sentAt = Date.now()
  const turn = (id: string, items: object[]) => ({
    id, chat: chat.id, input: { text: '提问 ' + id, sentAt }, status: 'completed', items,
  })
  const image = { id: 'g', type: 'activity', action: { type: 'generate' }, status: 'completed', text: '生成图像' }
  const answer = { id: 'a', type: 'message', phase: 'final_answer', text: '**夏天。**\n\n[院子](https://example.org)。', sentAt }
  const turns = [
    turn('photo', [{ ...answer, id: 'intro', phase: 'commentary', text: '准备生成' }, image, answer]),
    turn('only', [image]),
    turn('long', [{ ...answer, text: '第一段。' + '字'.repeat(4096) }]),
  ]
  type Audio = { text: string, lang: string, voice: unknown, onstart(): void, onend(): void, onerror(): void }
  const spoken: Audio[] = []
  let cancelled = 0
  const voice = { lang: 'zh_CN', localService: true }
  let stream!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); stream = this }
    close() {}
    sync() { this.dispatchEvent(new window.MessageEvent('refresh', { data: JSON.stringify({ started: chat.id }) })) }
  }
  Object.assign(window, {
    EventSource: Stream,
    SpeechSynthesisUtterance: class {
      text: string
      constructor(text: string) { this.text = text }
    },
    speechSynthesis: {
      getVoices: () => [voice],
      speak: (value: Audio) => spoken.push(value),
      cancel: () => { cancelled++ },
    },
  })
  const requests: unknown[] = []
  const pending = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats, providers: [provider], channels: [], tasks: [] })
    if (url === '/api/agent/models/other') return Response.json([{ id: 'model', name: 'Model', efforts: [] }])
    if (url.endsWith('/tool-image')) return new Response('png', { headers: { 'content-type': 'image/png' } })
    if (url === '/api/agent/chats/c') return Response.json({ turns, requests: [], canBranch: true })
    if (url === '/api/agent/chats/c/branch') {
      requests.push(JSON.parse(String(init.body)))
      await pending.promise
      chats.push({ ...chat, id: 'new', title: '分支 · 照片' })
      return Response.json({ chat: 'new', project: project.id, provider: provider.id })
    }
    if (url === '/api/agent/chats/new') return Response.json({
      turns: [{ ...turns[0], chat: 'new', id: 'forked' }], requests: [], canBranch: false,
    })
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell', 'flowx-media-preview'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const label = (title: string) => '[aria-label="' + title + '"]'
  await wait('.ag-reply-actions.latest')
  const [first, only, latest] = [...document.querySelectorAll<HTMLElement>('.ag-reply-actions')]
  const labels = (row: HTMLElement) => [...row.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))
  assert.deepEqual(labels(first), ['复制', '朗读', '更多操作'])
  assert.deepEqual(labels(only), ['更多操作'])
  assert.ok(first.previousElementSibling!.matches('.ag-generation'))
  const feed = find('.ag-messages')!
  feed.scrollTop = 96
  const play = first.querySelector<HTMLButtonElement>(label('朗读'))!
  voice.localService = false
  play.click()
  assert.equal(spoken.length, 0, 'Do not send reply text to a network voice')
  assert.match((await wait('.ag-error')).textContent!, /本地语音/)
  voice.localService = true
  play.click()
  await wait(label('正在加载音频…'))
  assert.equal(find('.ag-error'), null)
  assert.equal(spoken[0].text, '夏天。 院子。')
  assert.equal(spoken[0].voice, voice)
  spoken[0].onstart()
  await wait(label('停止朗读'))
  const other = latest.querySelector<HTMLButtonElement>(label('朗读'))!
  other.click()
  await wait(label('正在加载音频…'))
  assert.equal(cancelled, 1)
  spoken[0].onerror()
  assert.equal(spoken[1].text, '第一段。')
  spoken[1].onstart()
  spoken[1].onend()
  assert.equal(spoken[2].text.length, 4096)
  await wait(label('停止朗读'))
  assert.equal(find('.ag-error'), null)
  other.click()
  await waitFor(() => other.getAttribute('aria-label') === '朗读')
  assert.equal(cancelled, 2)
  play.click()
  spoken[3].onerror()
  assert.match((await wait('.ag-error')).textContent!, /未能朗读此回复/)
  play.click()
  spoken[4].onstart()
  await wait(label('停止朗读'))
  assert.equal(find('.ag-error'), null)

  const more = first.querySelector<HTMLButtonElement>(label('更多操作'))!
  const item = '.ag-reply-actions [role=menuitem]'
  more.click()
  const branch = await wait(item)
  assert.equal(branch.textContent, '在新聊天中创建分支')
  assert.equal(document.activeElement, branch)
  branch.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !find(item))
  assert.equal(document.activeElement, more)
  assert.equal(feed.scrollTop, 96)
  turns.push({ ...turn('busy', []), status: 'running' })
  stream.sync()
  await wait('.ag-working')
  assert.ok(only.isConnected)
  more.click()
  const busy = await wait(item)
  assert.ok(busy.matches(':disabled'))
  assert.equal(document.activeElement, busy.parentElement)
  busy.parentElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !find(item))
  turns.pop()
  stream.sync()
  await wait('.ag-reply-actions.latest')
  more.click()
  const submit = await wait(item)
  submit.click()
  await waitFor(() => more.getAttribute('aria-busy') === 'true')
  more.click()
  const disabled = await wait(item)
  assert.ok(disabled.matches(':disabled'))
  disabled.click()
  assert.equal(feed.scrollTop, 96)
  assert.deepEqual(requests, [{ turn: 'photo' }])
  pending.resolve()
  await waitFor(() => find('.ag-head')?.textContent === '分支 · 照片')
  await wait('.ag-reply-actions.latest')
  await waitFor(() => cancelled === 3)
  assert.deepEqual(labels(find('.ag-reply-actions')!), ['复制', '朗读'])
  assert.equal(document.querySelectorAll('.ag-reply-actions').length, 1)
})
