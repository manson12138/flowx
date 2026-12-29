/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

async function sidebar(t: TestContext, names: string[]) {
  const restore = installDom()
  const projects = names.map(name => ({ id: name, name, cwd: '/tmp/' + name, bindings: {} }))
  const chats = projects.flatMap(({ id }) => Array.from({ length: 7 }, (_, i) =>
    ({ id: id + i, project: id, title: id + ' 聊天 ' + i })))
  Object.assign(window, { EventSource: class extends window.EventTarget { close() {} } })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/agent')
    return Response.json({ projects, chats, providers: [], channels: [], tasks: [] })
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  kernel.get('shell').navigate('agent', { project: projects[0].id })
  const wait = (selector: string) => waitFor(() => document.querySelector<HTMLElement>(selector), selector)
  const tree = await wait('.ag-tree')
  return { tree, wait }
}

test('Agent keeps the initially open project expanded when switching projects', async t => {
  const { tree, wait } = await sidebar(t, ['flowx', 'majiang'])
  const first = await wait('[aria-label="flowx，/tmp/flowx"][aria-expanded=true]')
  const second = await wait('[aria-label="majiang，/tmp/majiang"][aria-expanded=false]')
  const row = await wait('.ag-nested [aria-label="flowx 聊天 0"]')
  tree.scrollTop = 24
  second.click()
  await wait('.selected [aria-label="majiang，/tmp/majiang"][aria-expanded=true]')
  assert.equal(first.getAttribute('aria-expanded'), 'true')
  assert.equal(tree.querySelector('.ag-nested [aria-label="flowx 聊天 0"]'), row)
  assert.equal(tree.scrollTop, 24)

  second.click()
  await wait('[aria-label="majiang，/tmp/majiang"][aria-expanded=false]')
  assert.equal(first.getAttribute('aria-expanded'), 'true')
  const newChat = await wait('[aria-label="在 flowx 新建聊天"]')
  newChat.click()
  await wait('.selected [aria-label="flowx，/tmp/flowx"]')
  assert.equal(second.getAttribute('aria-expanded'), 'false')
  assert.equal(first.getAttribute('aria-expanded'), 'true')
})

test('Agent project folds retain rows until closed and reverse in place', async t => {
  const { tree, wait } = await sidebar(t, ['Demo'])
  const header = await wait('.ag-group > .ag-row .ag-label')
  const group = await wait('.ag-group > .ag-reveal.expanded')
  const rows = () => tree.querySelectorAll('.ag-nested .ag-chat')
  const more = await wait('.ag-more[aria-expanded=false]')
  assert.equal(rows().length, 5)
  for (const selector of ['.ag-nested .ag-label', '.ag-tree > .ag-chat .ag-label', '.ag-more']) {
    assert.equal(window.getComputedStyle(await wait(selector)).cursor, 'default')
  }
  tree.scrollTop = 24
  more.click()
  await wait('.ag-nested > .ag-reveal.expanded')
  assert.equal(rows().length, 7)
  more.click()
  await wait('.ag-more[aria-expanded=false]')
  assert.equal(rows().length, 5)

  const closing = Promise.withResolvers<void>()
  Object.assign(group, { getAnimations: () => [{ transitionProperty: 'grid-template-rows', finished: closing.promise }] })
  const first = rows()[0]
  header.click()
  await wait('.ag-group > .ag-reveal[inert]')
  assert.equal(header.getAttribute('aria-expanded'), 'false')
  assert.equal(rows()[0], first)
  header.click()
  await wait('.ag-group > .ag-reveal.expanded')
  closing.resolve()
  await sleep(10)
  assert.equal(group.hasAttribute('inert'), false)
  assert.equal(rows()[0], first)
  header.click()
  await waitFor(() => !group.isConnected)
  assert.equal(rows().length, 0)
  assert.equal(tree.scrollTop, 24)
  assert.equal(tree.querySelectorAll(':scope > .ag-chat').length, 7)
})
