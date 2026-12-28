/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import test from 'node:test'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('Agent loads a viewed image on expansion, shares the URL with the dialog and releases it on close', async t => {
  const restore = installDom()
  const project = { id: 'p', name: 'flowx', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '查看图片', mode: 'ask', provider: 'codex', running: true }
  const image = { id: 'picture', type: 'activity', text: '/private/tmp/截图.png', action: { type: 'image' }, status: 'completed' }
  const turn = { id: 't', chat: chat.id, status: 'running', input: { text: '看图' }, items: [image] }
  let stream!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); stream = this }
    close() {}
  }
  Object.assign(window, { EventSource: Stream })
  const requests: RequestInit[] = []
  const pending = Promise.withResolvers<Response>()
  const create = t.mock.method(URL, 'createObjectURL')
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] })
    if (url === '/api/agent/models/codex') return Response.json([{ id: 'test', name: 'Test', efforts: [] }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/chats/c/viewed-image') {
      requests.push(init)
      if (requests.length === 2) return pending.promise
      return new Response('png', { headers: { 'content-type': 'image/png' } })
    }
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell', 'flowx-media-preview'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(20); restore() })
  const shell = kernel.get('shell')
  shell.navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const get = (selector: string) => waitFor(() => find(selector), selector)
  const group = await get('.ag-group-toggle')
  // jsdom parses the media queries but doesn't apply the desktop preferences.
  const rules = document.querySelector<HTMLStyleElement>('.ag-main style')!.sheet!.cssRules
  const desktop = document.createElement('style')
  desktop.textContent = [...rules].filter((rule): rule is CSSMediaRule =>
    rule instanceof window.CSSMediaRule && /hover: hover|prefers-reduced-motion: no-preference/.test(rule.conditionText))
    .flatMap(rule => [...rule.cssRules].map(child => child.cssText)).join('\n')
  document.head.append(desktop)
  for (const list of ['.ag-nested', '.ag-tree > .ag-chat']) {
    const arc = find(list + ' .ag-spin circle[stroke-dasharray]')!
    assert.equal(window.getComputedStyle(arc).animationName, 'ag-spin')
  }
  assert.equal(window.getComputedStyle(find('.ag-shimmer')!).animationDuration, '2s')
  const arrow = group.lastElementChild!
  assert.equal(window.getComputedStyle(arrow).opacity, '0')
  group.focus()
  assert.equal(window.getComputedStyle(arrow).opacity, '1')
  group.click()
  const row = await get('.ag-activity-row')
  row.focus()
  assert.equal(window.getComputedStyle(arrow).opacity, '0')
  desktop.remove()
  assert.ok(row.textContent?.includes('已查看图片'))
  assert.equal(requests.length, 0)
  const feed = find('.ag-messages')!
  feed.scrollTop = 75
  row.click()
  const thumb = await get('.fx-media-thumb:enabled')
  const src = thumb.querySelector('img')!.src
  assert.deepEqual(JSON.parse(String(requests[0].body)), { turn: 't', item: 'picture', index: 0 })
  assert.equal(new Headers(requests[0].headers).get('x-flowx-agent'), '1')
  assert.equal(await resolveObjectURL(src)?.text(), 'png')
  thumb.focus()
  thumb.click()
  const dialog = await get('.fx-media-viewer[open]')
  assert.equal(dialog.querySelector('img')!.src, src)
  stream.dispatchEvent(new window.MessageEvent('turn', { data: JSON.stringify({
    turn: { ...turn, activityTitle: '查看布局' }, requests: [],
  }) }))
  await get('.ag-group-toggle[aria-label="查看布局"]')
  assert.ok(find('.fx-media-thumb') === thumb)
  assert.equal(requests.length, 1)
  find('[aria-label="关闭预览"]')!.click()
  await waitFor(() => !dialog.isConnected)
  assert.ok(document.activeElement === thumb)
  assert.equal(feed.scrollTop, 75)
  row.click()
  await waitFor(() => !resolveObjectURL(src))
  assert.equal(thumb.isConnected, false)
  assert.equal(requests[0].signal!.aborted, true)

  row.click()
  await waitFor(() => requests[1])
  group.click()
  await waitFor(() => requests[1].signal!.aborted)
  pending.resolve(new Response('late'))
  await sleep(20)
  assert.equal(create.mock.callCount(), 1)
  group.click()
  ;(await get('.ag-activity-row')).click()
  const next = await get('.fx-media-thumb:enabled')
  const reopened = next.querySelector('img')!.src
  assert.notEqual(reopened, src)
  next.click()
  await get('.fx-media-viewer[open]')
  shell.navigate('plugins')
  await waitFor(() => !resolveObjectURL(reopened))
  assert.ok(!find('.fx-media-viewer'))
  assert.ok(feed.querySelector('.fx-media-thumb:disabled'))
  assert.ok(!feed.querySelector('.fx-media-thumb img'))
  shell.navigate('agent')
  await get('.fx-media-thumb:enabled')
  assert.equal(requests.length, 4)
  assert.ok(find('.ag-messages') === feed)
})
