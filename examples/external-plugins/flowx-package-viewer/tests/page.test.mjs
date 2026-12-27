import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { apply } from '../client.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

async function mount(t) {
  const dom = new JSDOM('<aside></aside><main></main>', { pretendToBeVisual: true })
  const { window } = dom
  const { document } = window
  const globals = { window, document, Node: window.Node, AbortController: window.AbortController,
    getComputedStyle: window.getComputedStyle.bind(window) }
  const original = new Map(Object.keys(globals).map(k => [k, globalThis[k]]))
  Object.assign(globalThis, globals)
  const data = {
    revision: 'abc', scanned: 100, checked: 100, results: [], progress: '',
    managers: [
      { id: 'brew', name: 'Homebrew', version: '7', self: null, items: [
        { id: 'one', name: 'demo', description: '<img src=x>', version: '2', latest: '3', manager: 'brew', kind: 'Formula' },
        { id: 'two', name: 'extra', version: '1', latest: '2', manager: 'brew', kind: 'Cask' },
      ] },
      { id: 'npm', name: 'npm', version: '12', self: { label: 'npm', current: '12.0.0', latest: '12.1.0', command: ['npm', 'install', '-g', 'npm@12.1.0'] }, items: [
        { id: 'cli', name: 'tool', version: '1', latest: '3', manager: 'npm', kind: 'Global' },
      ] },
    ],
  }
  const requests = [], reads = []
  const wait = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') {
      assert.equal(init.headers['x-flowx-package-viewer'], '1')
      requests.push({ url, ...JSON.parse(init.body) })
      if (url.endsWith('/refresh')) await wait.promise
    }
    if (init.method === 'GET') reads.push(url)
    if (url.endsWith('/status') || init.method === 'POST') return Response.json({ revision: data.revision, progress: data.progress })
    return Response.json(data)
  })
  let page
  apply({ shell: { registerPage(meta, view) {
    assert.equal(meta.id, 'package-viewer')
    page = view({ sidebar: document.querySelector('aside'), closeSidebar() {} })
    document.querySelector('main').append(page.node)
  } } })
  t.after(() => {
    page.dispose()
    window.close()
    for (const [key, value] of original) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  })
  await tick()
  return { document, data, page, requests, reads, wait, get: selector => document.querySelector(selector) }
}

test('refresh reuses the selected row, focus and independent scroll positions even after waiting', async t => {
  const { get, wait, data, document } = await mount(t)
  const row = get('.pv-row'), list = get('.pv-list'), side = get('.pv-side nav'), panel = get('.pv-detail')
  assert.equal(get('.pv-detail h2').textContent, 'demo')
  assert.equal(get('img'), null)
  list.scrollTop = 200
  side.scrollTop = 30
  panel.scrollTop = 70
  get('.pv-refresh').click()
  assert.equal(get('.pv-refresh').disabled, true)
  assert.equal(list.scrollTop, 200)
  row.focus()
  list.scrollTop = 310
  panel.scrollTop = 125
  data.revision = 'new'
  data.managers[0].items[0].latest = '4'
  wait.resolve()
  await tick()
  assert.equal(get('.pv-row'), row)
  assert.equal(document.activeElement, row)
  assert.equal(get('.pv-list').scrollTop, 310)
  assert.equal(get('.pv-side nav').scrollTop, 30)
  assert.equal(get('.pv-detail').scrollTop, 125)
  assert.equal(get('.pv-latest').textContent, '↑ 4')
})

test('batch approval is limited to visible matches, and cancel or page removal never submits a write', async t => {
  const { get, requests, page, document } = await mount(t)
  get('.pv-tools .fx-btn-primary').click()
  assert.match(get('dialog h2').textContent, /3 个/)
  get('dialog footer button').click()
  await tick()
  assert.equal(requests.length, 0)
  const search = get('input')
  search.value = 'demo'
  search.dispatchEvent(new document.defaultView.Event('input'))
  get('.pv-tools .fx-btn-primary').click()
  assert.match(get('dialog .pv-confirm').textContent, /demo  2 → 3/)
  get('dialog .fx-btn-primary').click()
  await tick()
  assert.deepEqual(requests, [{ url: '/api/package-viewer/action', revision: 'abc', action: 'update', ids: ['one'] }])
  get('[data-control=remove]').click()
  assert.match(get('dialog h2').textContent, /卸载 demo/)
  page.node.remove()
  await tick()
  assert.equal(get('dialog'), null)
  assert.equal(requests.length, 1)
})

test('manager filtering and self-update, single package removal, and separate registry approval', async t => {
  const { get, requests, wait } = await mount(t)
  assert.equal(get('.pv-self').hidden, true)
  assert.equal(get('.pv-list h2 strong').textContent, '2 个包可更新')
  assert.match(get('.pv-self:not([hidden])').textContent, /更新 npm12.0.0 → 12.1.0/)
  get('.pv-side button:last-child').click()
  assert.equal(get('.pv-page h1').textContent, 'npm')
  get('.pv-list section:not([hidden]) .pv-self').click()
  assert.equal(get('dialog code').textContent, 'npm install -g npm@12.1.0')
  get('dialog .fx-btn-primary').click()
  await tick()
  assert.equal(requests[0].action, 'self')
  assert.equal(requests[0].manager, 'npm')
  get('.pv-row').click()
  get('[data-control=remove]').click()
  get('dialog .fx-btn-danger').click()
  await tick()
  assert.equal(requests[1].action, 'remove')
  assert.deepEqual(requests[1].ids, ['cli'])
  get('.pv-refresh + button').click()
  assert.equal(requests.length, 2)
  assert.match(get('dialog p').textContent, /包名和版本/)
  get('dialog .fx-btn-primary').click()
  wait.resolve()
  await tick()
  assert.deepEqual(requests[2], { url: '/api/package-viewer/refresh', online: true })
})

test('a manager update is visible alone, excluded from bulk upgrades, and removed after a refresh', async t => {
  const { get, data } = await mount(t)
  const updates = get('.pv-side button:nth-child(2)')
  assert.equal(updates.querySelector('.pv-count').textContent, '3 个包、1 个管理器')
  for (const m of data.managers) m.items = []
  data.revision = 'self'
  window.dispatchEvent(new window.Event('focus'))
  await tick()
  updates.click()
  assert.equal(updates.querySelector('.pv-count').textContent, '1 个管理器')
  assert.match(get('.pv-meta').textContent, /1 个管理器可更新/)
  assert.equal(get('.pv-empty').hidden, true)
  assert.ok(get('.pv-list section:not([hidden]) .pv-self:not([hidden])'))
  assert.equal(get('.pv-tools .fx-btn-primary').disabled, true)
  data.managers[1].self = null
  data.revision = 'done'
  window.dispatchEvent(new window.Event('focus'))
  await tick()
  assert.equal(get('.pv-self:not([hidden])'), null)
  assert.equal(get('.pv-empty').hidden, false)
  assert.equal(updates.querySelector('.pv-count').textContent, '0')
})

test('progress polls reuse the snapshot, large lists stay bounded and search covers unmounted packages', async t => {
  const { data, reads, get, document } = await mount(t)
  data.revision = 'large'
  data.managers[0].items = Array.from({ length: 10000 }, (_, index) => ({
    id: 'demo' + index, name: 'demo-' + index, version: '1', manager: 'brew', kind: 'Formula',
  }))
  window.dispatchEvent(new window.Event('focus'))
  await tick()
  const row = get('.pv-row')
  assert.equal(row.parentNode.getAttribute('aria-setsize'), '10000')
  assert.ok(document.querySelectorAll('.pv-row').length < 40)
  data.progress = '正在检查更新'
  window.dispatchEvent(new window.Event('focus'))
  await tick()
  assert.equal(get('.pv-row'), row)
  assert.equal(reads.filter(url => url === '/api/package-viewer').length, 2)
  assert.equal(get('.pv-report').textContent, data.progress)
  const search = get('input')
  search.value = 'demo-9999'
  search.dispatchEvent(new window.Event('input'))
  assert.equal(get('.pv-row b').textContent, 'demo-9999')
  assert.equal(get('.pv-refresh').disabled, true)
})
