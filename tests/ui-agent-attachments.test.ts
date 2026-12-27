/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

test('Agent accepts file drops throughout the conversation, previews drafts and removes only the chosen image', async t => {
  const restore = installDom()
  const project = { id: 'p', name: 'demo', bindings: {} }
  const provider = { id: 'fixture', name: 'Test', modes: [{ id: 'ask', name: 'Ask' }] }
  const chat = { id: 'c', project: 'p', title: '对话', mode: 'ask', provider: provider.id }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], channels: [], providers: [provider] })
    if (url === '/api/agent/models/fixture') return Response.json([{ id: 'test', name: 'Test', efforts: [], images: true }])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [], requests: [] })
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'flowx-media-preview', 'ui-shell'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(25); restore() })
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const wait = (selector: string) => waitFor(() => find(selector), selector)
  const thread = await wait('.ag-messages')
  const input = await wait('.ag-box textarea') as HTMLTextAreaElement
  await wait('.ag-model')
  thread.scrollTop = 143
  const drag = (type: string, files: File[] = [], types = ['Files'], target = thread) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer: { types, files }, clipboardData: { files } })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  assert.equal(drag('dragover', [], ['text/plain']), false)
  assert.equal(drag('dragenter'), true)
  await wait('.ag-drop')
  drag('dragenter', [], ['Files'], input)
  drag('dragleave')
  assert.ok(find('.ag-drop'))
  drag('dragleave', [], ['Files'], input)
  await waitFor(() => !find('.ag-drop'))
  const file = (text: string) => new window.File([text], text + '.webp', { type: 'image/webp' })
  drag('dragover')
  assert.ok(drag('drop', [file('one'), new window.File(['abc'], 'note.md', { type: 'text/plain' })]))
  await wait('.ag-attachment')
  assert.ok(!find('.ag-drop'))
  assert.match(input.value, /note.md\n\nabc/)
  drag('paste', [file('two')], ['Files'], input)
  const second = await wait('[aria-label="放大查看附件 2"]')
  second.focus()
  second.click()
  const preview = await wait('.fx-media-stage img') as HTMLImageElement
  assert.equal(preview.src, 'data:image/webp;base64,dHdv')
  find('[aria-label="上一张"]').click()
  await waitFor(() => preview.src === 'data:image/webp;base64,b25l')
  find('[aria-label="关闭预览"]').click()
  await waitFor(() => document.activeElement === second)
  find('[aria-label="移除图片 1"]').click()
  await waitFor(() => !find('[aria-label="移除图片 2"]'))
  assert.equal((find('.ag-attachment img') as HTMLImageElement).src, 'data:image/webp;base64,dHdv')
  assert.ok(!find('dialog'))
  assert.equal(document.activeElement, input)
  assert.equal(find('.ag-messages'), thread)
  assert.equal(thread.scrollTop, 143)
  assert.ok(drag('drop', [new window.File(['bad'], 'a.exe')]))
  assert.match((await wait('.ag-error')).textContent!, /图片或纯文本/)
  assert.ok(find('.ag-attachment'))
  find('[aria-label="移除图片 1"]').click()
  await waitFor(() => !find('.ag-images'))
  assert.match(input.value, /note.md/)
})
