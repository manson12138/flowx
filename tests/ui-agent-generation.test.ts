/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import test from 'node:test'
import { boot, clientPlugin, installDom } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'
// @ts-expect-error browser client is a plain JS module
import { estimatedProgress } from '../plugins/flowx-agent/client.modules/generation.js'

test('Image progress uses elapsed time and leaves completion to the provider', () => {
  assert.deepEqual([-1, 0, 2250, 4500, 24750, 38250, 45000, 75000, 115000, 600000].map(estimatedProgress),
    [3, 3, 14, 25, 58, 88, 90, 96, 99, 99])
})

test('Agent shows generation progress, then the answer, natural-size result and actions in order', async t => {
  const restore = installDom(undefined, true)
  const project = { id: 'p', name: 'flowx', cwd: '/repo', self: true, bindings: {} }
  const chat = { id: 'c', project: project.id, title: '画插画', mode: 'ask', provider: 'codex', running: true }
  const skill = { id: 'read', type: 'activity', text: 'cat SKILL.md', status: 'completed',
    action: { type: 'read', path: '/home/me/.codex/skills/.system/imagegen/SKILL.md', target: 'SKILL.md' },
    activityLabel: { summary: '制作绘本风格头像', past: '已制作绘本风格头像' } }
  const now = Date.now()
  const image = { id: 'gen', type: 'activity', action: { type: 'generate', startedAt: now - 9200 },
    status: 'inProgress', text: '生成图像' }
  const result = { ...image, status: 'completed' }
  const intro = { id: 'intro', type: 'message', phase: 'commentary', text: '我会用 imagegen 生成一张照片。' }
  const update = { ...intro, id: 'update', text: '照片还在生成中。' }
  const final = { id: 'final', type: 'message', phase: 'final_answer', text: '**夏天的院子。**\n\n保留胶片颗粒。' }
  const turn = { id: 't', chat: chat.id, input: { text: '画一张头像' }, status: 'running', items: [skill, image] }
  let stream!: Stream
  class Stream extends window.EventTarget {
    constructor() { super(); stream = this }
    close() {}
    send(items: object[], status = 'running') {
      this.dispatchEvent(new window.MessageEvent('turn', {
        data: JSON.stringify({ turn: { ...turn, items, status }, requests: [] }),
      }))
    }
  }
  Object.assign(window, { EventSource: Stream })
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/agent') return Response.json({ projects: [project], chats: [chat], tasks: [], channels: [],
      providers: [{ id: 'codex', name: 'Codex', modes: [{ id: 'ask', name: '由我批准', policy: 'ask' }] }] })
    if (url === '/api/agent/models/codex') return Response.json([])
    if (url === '/api/agent/chats/c') return Response.json({ turns: [turn], requests: [] })
    if (url === '/api/agent/chats/c/tool-image') {
      requests.push(init)
      return new Response('png', { headers: { 'content-type': 'image/png' } })
    }
    throw Error(url)
  })
  const kernel = await boot({ plugins: ['flowx-agent', 'ui-shell', 'flowx-media-preview'].map(clientPlugin) })
  t.after(async () => { kernel.disposePlugins(); await sleep(20); restore() })
  kernel.get('shell').navigate('agent', { project: project.id, chat: chat.id })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const get = (selector: string) => waitFor(() => find(selector), selector)
  const badge = await get('.ag-generation-percent')
  const initial = parseInt(badge.textContent!)
  assert.ok(initial >= 25 && initial < 99)
  assert.equal(find('progress')!.getAttribute('aria-valuetext'), '预计进度 ' + initial + '%')
  assert.equal(find('.ag-group-toggle')!.textContent, '已制作绘本风格头像')
  assert.equal(find('.ag-summary')!.textContent, '已读取Imagegen 技能')
  assert.equal(find('.ag-group-toggle > svg')!.outerHTML, find('.ag-activity-row > svg')!.outerHTML)
  assert.ok(!find('.ag-working,.ag-shimmer,.ag-generation img'))
  assert.equal(requests.length, 0)
  const feed = find('.ag-messages')!
  feed.scrollTop = 75
  const dots = find('canvas.ag-generation-dots')!
  assert.ok(dots)
  find('.ag-group-toggle')!.click()
  await waitFor(() => !find('.ag-summary'))
  stream.send([{ ...skill, activityLabel: { summary: '查看图片生成技能说明', past: '已查看图片生成技能说明' } }, { ...image }])
  await waitFor(() => parseInt(badge.textContent!) > initial)
  assert.ok(find('.ag-generation-dots') === dots)
  assert.equal(find('.ag-group-toggle')!.textContent, '制作图像')
  assert.equal(find('.ag-group-toggle')!.title, '已读取Imagegen 技能')
  assert.equal(find('.ag-group-toggle')!.getAttribute('aria-expanded'), 'false')
  stream.send([skill, result])
  const thumb = await get('.ag-generation .fx-media-thumb:enabled')
  assert.equal(badge.isConnected, false)
  assert.deepEqual(JSON.parse(String(requests[0].body)), { turn: 't', item: 'gen', index: 0 })
  const img = thumb.querySelector('img')!
  const src = img.src
  for (const [width, height, limit] of [[1024, 1024, '25rem'], [1024, 1536, '25rem'], [2048, 1024, '100%'], [1536, 1024, '30rem']] as const) {
    Object.defineProperties(img, {
      naturalWidth: { value: width, configurable: true }, naturalHeight: { value: height, configurable: true },
    })
    img.dispatchEvent(new window.Event('load'))
    await waitFor(() => Math.abs(parseFloat(find('.ag-generated')!.style.aspectRatio) - width / height) < .000001)
    assert.equal(find('.ag-generated')!.style.maxWidth, limit)
  }
  thumb.focus()
  thumb.click()
  const viewer = await get('.fx-media-viewer')
  stream.send([intro, skill, result, update, final], 'completed')
  await get('.ag-reply-actions')
  assert.ok(!find('.ag-steps,.ag-group-toggle'))
  assert.deepEqual(Array.from(document.querySelectorAll('article .ag-md,article .ag-summary,article .ag-generation,article .ag-reply-actions'),
    el => el.classList.contains('ag-reply-actions') ? '操作' : el.classList.contains('ag-generation') ? '成图' : el.textContent),
    [intro.text, '已读取Imagegen 技能', update.text, '夏天的院子。保留胶片颗粒。', '成图', '操作'])
  assert.equal(find('.ag-md strong')!.textContent, '夏天的院子。')
  assert.ok(find('.ag-activity-row > svg'))
  assert.equal(viewer.querySelector('img')!.src, src)
  assert.ok(find('.fx-media-viewer') === viewer)
  find('[aria-label="关闭预览"]')!.click()
  await waitFor(() => !viewer.isConnected)
  assert.ok(document.activeElement === thumb)
  // A turn that also used unrelated tools still has collapsible work.
  const command = { id: 'command', type: 'activity', text: 'pwd', status: 'completed', action: { type: 'command' } }
  stream.send([command, intro, skill, result, update, final], 'completed')
  const steps = await get('.ag-steps')
  steps.click()
  await get('.ag-process .ag-summary')
  assert.ok(find('.ag-generation button') === thumb)
  assert.equal(document.querySelectorAll('.ag-generation').length, 1)
  assert.equal(requests.length, 1)
  assert.equal(feed.scrollTop, 75)
  stream.send([result, { ...image, id: 'another', action: { type: 'generate', startedAt: now - 600000 } }])
  assert.equal((await get('.ag-generation-percent')).textContent, '99%')
  stream.send([result, { ...image, id: 'another', status: 'failed' }], 'failed')
  assert.equal((await get('.ag-activity-row')).textContent, '图像生成失败')
  assert.ok(!find('progress'))
  assert.ok(find('.ag-generation button') === thumb)
  stream.send([result, { ...result, id: 'another' }, final], 'completed')
  const second = await get('.ag-generation-strip button:last-child')
  const secondImage = await get('.ag-generated [hidden] img')
  assert.equal(requests.length, 2)
  second.click()
  await waitFor(() => second.getAttribute('aria-pressed') === 'true')
  assert.ok(!secondImage.closest('[hidden]'))
  assert.ok(thumb.closest('[hidden]'))
  find('.ag-generation-strip button')!.click()
  await waitFor(() => !thumb.closest('[hidden]'))
  assert.equal(thumb.querySelector('img')!.src, src)
  stream.send([skill, image], 'interrupted')
  await waitFor(() => find('.ag-activity-row[role=status]')?.textContent === '图像生成已中断')
  assert.equal(find('.ag-group-toggle')!.textContent, '制作绘本风格头像')
  assert.equal(window.getComputedStyle(find('.ag-activity-row')!).alignItems, 'center')
  assert.ok(!find('.ag-generation,progress'))
  assert.equal(requests.length, 2)
  await waitFor(() => !resolveObjectURL(src))
})
