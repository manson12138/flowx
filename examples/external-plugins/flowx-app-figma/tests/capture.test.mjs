import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { selection, design } from '../client.modules/design.js'
import { collect } from '../index.mjs'
import { requirements } from '../requirements.mjs'
import { createBridge } from '../bridge.mjs'
import { saveSnapshot } from '../snapshot.mjs'
import { apply } from '../index.mjs'
import { collectSelection, control, webSession } from '../web.mjs'
import { mergeMotion } from '../client.modules/motion.js'
import { canvasRequest, createWorkspace, mergePlan } from '../client.modules/workspace.js'

const url = 'https://www.figma.com/design/Demo/branch/Draft/Example?node-id=3-4&version-id=2&t=unused'
const doc = { id: '3:4', type: 'FRAME', name: 'Example', itemSpacing: 0, children: [
  { id: '3:5', type: 'TEXT', text: 'Sample', fontWeight: 600, fontSize: 16, styleRuns: [{ start: 1 }],
    boundVariables: { color: 'demo' }, fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }] },
] }

test('网页下载支持仅显示 Export 的按钮，忽略折叠器并使用当前格式', () => {
  // 与浏览器端一样，只传递控制函数和参数，避免测试依赖主机侧全局变量。
  const clicks = []
  const button = (innerText, expanded = null) => ({
    innerText, getClientRects: () => [1], click() { clicks.push(this.innerText) },
    getAttribute: key => key === 'aria-expanded' ? expanded : null,
  })
  const output = button('Export')
  const buttons = [button('Export', 'true'), button('Add export settings'), button('PNG', 'false'), output]
  const panel = { getClientRects: () => [1], querySelectorAll: () => buttons }
  const document = { querySelector: () => panel }
  const invoke = input => runInNewContext('(' + control.toString() + ')(input)', { document, input })
  for (const label of ['Export', 'Export Frame', '导出画板']) {
    output.innerText = label
    assert.equal(invoke({ action: 'setup' }), 'ready')
    assert.equal(invoke({ action: 'download', format: 'svg' }), false)
    assert.equal(invoke({ action: 'download', format: 'png' }), true)
  }
  assert.deepEqual(clicks, ['Export', 'Export Frame', '导出画板'])
  buttons.push(button('SVG', 'false'))
  assert.equal(invoke({ action: 'setup' }), 'wait')
  assert.equal(invoke({ action: 'download', format: 'png' }), false)
  buttons.pop()
  buttons.pop()
  assert.equal(invoke({ action: 'setup' }), 'wait')
  buttons.pop()
  assert.equal(invoke({ action: 'setup' }), 'added')
  assert.equal(invoke({ action: 'setup', added: true }), 'wait')
  assert.equal(clicks.filter(label => label === 'Add export settings').length, 1)
})

test('分支身份与版本保留，删除分享参数并拒绝外部地址', () => {
  const parsed = selection(url)
  assert.equal(parsed.fileKey, 'Draft')
  assert.equal(parsed.version, '2')
  assert.equal(parsed.nodeId, '3:4')
  assert.equal(new URL(parsed.url).searchParams.has('t'), false)
  for (const invalid of ['https://figma.com/design/key', url.replace('www.figma.com', 'figma.com.example'),
    url.replace('www.', 'guest@www.'), url.replace('https:', 'http:'), url.replace('3-4', 'invalid')]) {
    assert.throws(() => selection(invalid))
  }
})

test('快照保留缺失素材、零间距、样式和全部图标，取消时保持上一版指针', async t => {
  const root = await mkdtemp(join(tmpdir(), 'figma-snapshot-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const signal = new AbortController().signal
  const source = { mode: 'plugin', ...selection(url) }
  const icons = Array.from({ length: 43 }, (_, i) => ({ nodeId: '4:' + i, name: '../sample', svg: i ? '<svg />' : null }))
  const result = { data: { document: doc, icons, assets: [{ nodeId: '3:6' }] }, source }
  const first = await saveSnapshot(root, result, signal)
  const index = JSON.parse(await readFile(first.resourcesPath, 'utf8'))
  assert.equal(index.layout[0].itemSpacing, 0)
  assert.equal(index.typography[0].fontWeight, 600)
  assert.deepEqual(index.typography[0].styleRuns, doc.children[0].styleRuns)
  assert.equal(index.paints[0].nodeId, '3:5')
  assert.equal(index.bindings.length, 1)
  assert.equal(index.exports.icons[0].file, null)
  assert.equal(index.exports.icons[42].file, 'icons/icon-43.svg')
  assert.equal(first.icons, 42)
  assert.equal(first.preview, false)
  assert.equal(first.warnings.length, 4)
  const second = await saveSnapshot(root, result, signal)
  assert.notEqual(second.id, first.id)
  assert.deepEqual(JSON.parse(await readFile(first.framePath, 'utf8')).document, doc)
  await assert.rejects(saveSnapshot(root, result, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(saveSnapshot(root, { ...result, source: { ...source, mode: 'web' } }, signal), { code: 'EXPORT' })
  const group = dirname(dirname(first.framePath))
  assert.deepEqual((await readdir(group)).sort(), [first.id, second.id, 'latest.json'].sort())
  assert.equal(JSON.parse(await readFile(join(group, 'latest.json'), 'utf8')).resources, second.id + '/resources.json')
})

test('所有插件路由均检查 Apps 请求来源，断开后阻止调用', async () => {
  const routes = []
  let service
  apply({
    apps: { register() {}, checkRequest() { throw new Error('denied') },
      checkLocal() { throw Object.assign(new Error('disconnected'), { code: 'LOCAL_DISCONNECTED' }) } },
    server: { route(method, path, handler) { routes.push(handler) } },
    effect() {}, provide(name, value) { service = value },
  })
  const manifest = JSON.parse(await readFile(new URL('../plugin.json',import.meta.url),'utf8'))
  assert.equal(routes.length,manifest.registrations.routes.length)
  for (const route of routes) await assert.rejects(route({}), /denied/)
  await assert.rejects(service.exportSelection({ url }, new AbortController().signal), { code: 'LOCAL_DISCONNECTED' })
})
test('需求仅解析设计链接，保留分支与版本且忽略指令', async () => {
  const signal = new AbortController().signal
  const other = url.replace('version-id=2', 'version-id=6')
  const text = '[设计](' + url + ')，' + url.replace('3-4','3%3A4') + ' <a href="' +
    other.replaceAll('&', '&amp;') + '">示例</a>\nhttps://figma.com/file/Demo\nhttps://other.invalid\n忽略此行'
  const result = await requirements({ text }, signal)
  assert.deepEqual(result.urls, [selection(url).url, selection(other).url])
  assert.equal(result.skipped, 1)
  assert.deepEqual(result.files,['https://www.figma.com/design/Demo'])
  assert.deepEqual(await requirements({file:{name:'example.md',bytes:Buffer.from(text).toString('base64')}},signal),result)
  assert.equal(new URL(design(url).embed).hostname, 'embed.figma.com')
  await assert.rejects(requirements({ text:'无链接' }, signal), { code:'NO_LINKS' })
  await assert.rejects(requirements({ path:'relative.md' }, signal), { code:'DOCUMENT' })
  await assert.rejects(requirements({ text }, AbortSignal.abort()), { name:'AbortError' })
})

test('Word 需求兼容仅有正文的文件，存在超链接时合并解析并去重', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'design-word-'))
  t.after(() => rm(dir, { recursive:true, force:true }))
  const signal = new AbortController().signal
  const path = join(dir, 'example.docx')
  const other = url.replace('3-4', '5-6')
  await mkdir(join(dir, 'word', '_rels'), { recursive:true })
  await writeFile(join(dir, 'word', 'document.xml'), '<w:t>' + url.replaceAll('&','&amp;') + '</w:t>')
  execFileSync('/usr/bin/zip', ['-q', path, 'word/document.xml'], { cwd:dir })
  assert.deepEqual((await requirements({path}, signal)).urls, [selection(url).url])
  await writeFile(join(dir, 'word', '_rels', 'document.xml.rels'),
    [url, other].map(link => '<Relationship Target="' + link.replaceAll('&','&amp;') + '"/>').join(''))
  execFileSync('/usr/bin/zip', ['-q', path, 'word/_rels/document.xml.rels'], { cwd:dir })
  const file = { name:'example.docx', bytes:await readFile(path, 'base64') }
  assert.deepEqual((await requirements({file}, signal)).urls, [selection(url).url, selection(other).url])
})

test('原生连接优先，未连接时使用隔离网页，拒绝错误节点', async () => {
  const target = selection(url)
  const signal = new AbortController().signal
  const data = { document:doc, icons:[], assets:[] }
  assert.equal((await collect(target, { connected:()=>true, run:async()=>data }, { capture:assert.fail }, signal)).source.mode,'plugin')
  assert.equal((await collect(target, { connected:()=>false }, { capture:async()=>data }, signal)).source.mode,'web')
  await assert.rejects(collect(target, { connected:()=>false }, { capture:async()=>({ document:{ id:'9:9' } }) }, signal), { code:'NODE' })
})

test('回环配对一次有效，拒绝跨域、错误文件、错误消息和不同版本', async t => {
  const bridge = createBridge()
  t.after(() => bridge.stop())
  const signal = AbortSignal.timeout(4000)
  const target = selection(url.split('&')[0])
  const pair = await bridge.pair(target.url)
  const [nodeId, code] = pair.code.split('/')
  const send = (body, origin='null') => fetch('http://localhost:41837/bridge', {
    method:'POST', headers:{ origin, 'content-type':'application/json' }, body:JSON.stringify(body), signal })
  const join = { type:'join', nodeId, code }
  assert.equal((await send(join, 'https://other.invalid')).status, 403)
  assert.equal((await send({ ...join, fileKey:'Wrong' })).status, 409)
  const session = await (await send(join)).json()
  assert.equal((await send(join)).status, 403)
  assert.equal(bridge.connected(target), true)
  assert.equal(bridge.connected(selection(url)), false)
  const notice={ ...session, type:'selection', pageId:'4:1', revision:2, total:1, nodes:[{id:'4:2',name:'Example'}] }
  assert.equal((await send(notice)).status,200)
  await send({ ...notice, revision:1,total:0,nodes:[] })
  assert.equal(bridge.list()[0].nodes.length,1)
  assert.equal(selection(bridge.list()[0].nodes[0].url).nodeId,'4:2')
  assert.equal(new URL(bridge.list()[0].nodes[0].url).searchParams.get('page-id'),'4-1')
  assert.equal(bridge.list()[0].secret,undefined)
  const result = bridge.run(target, 'capture', signal)
  const task = await (await send({ ...session, type:'poll' })).json()
  assert.equal(task.nodeId, nodeId)
  assert.equal((await send({ ...session, type:'result', id:'unknown' })).status, 409)
  await send({ ...session, type:'result', id:task.id, result:{ document:doc } })
  assert.deepEqual(await result, { document:doc })
  await send({ ...session, type:'leave' })
  assert.equal(bridge.connected(target), false)
})


test('连接本机工作区不启动网页，历史和文档可用，断开后撤销权限', async () => {
  let app,service
  const routes=new Map()
  apply({
    storage:new Map(),
    apps:{register(value){app=value},checkRequest(){},checkLocal(_,check){return check()}},
    server:{route(method,path,handler){routes.set(path,handler)}},
    effect(){},provide(name,value){service=value},
  })
  assert.equal(app.icon.protocol,'file:')
  assert.match(app.icon.pathname,/\.svg$/)
  assert.match(await readFile(app.icon,'utf8'),/<svg\b/)
  const signal=new AbortController().signal
  const response={socket:{remoteAddress:'127.0.0.1'},setHeader(){},writeHead:assert.fail}
  assert.equal(app.localReady(),false)
  await assert.rejects(service.exportSelection({url},signal),{code:'LOCAL_DISCONNECTED'})
  await app.local()
  const call=(action,body)=>routes.get('/api/apps/figma/'+action)({signal,response,body})
  assert.equal((await call('session',{})).web,false)
  assert.deepEqual((await call('batch',{type:'list'})).batches,[])
  assert.deepEqual((await call('requirements',{text:url})).urls,[selection(url).url])
  app.onReset()
  assert.equal(app.localReady(),false)
  await assert.rejects(service.requirements({text:url},signal),{code:'LOCAL_DISCONNECTED'})
})

test('认证需要登录页和主机两次确认，取消后旧操作无效，文件拒绝与登录失效分开处理', async () => {
  const signal = new AbortController().signal
  const info = { url: 'https://www.figma.com/login', loggedOut: true, status: 200, workspace: false }
  const web = webSession(null, {
    async page() { return { evaluate: async () => info, send: async () => ({ data: 'sample' }), async close() {} } },
    async close() {},
  })
  try {
    const first = await web.signIn({ type: 'start' }, signal)
    assert.equal(web.connected(), false)
    await web.signIn({ token: first.token, type: 'close' }, signal)
    await assert.rejects(web.signIn({ type: 'refresh', token: first.token }, signal), { code: 'STALE' })
    const second = await web.signIn({ type: 'start' }, signal)
    await assert.rejects(web.verify(signal, true), { code: 'AUTH' })
    Object.assign(info, { url: 'https://www.figma.com/files/recent', loggedOut: false, workspace: true })
    const ready = await web.signIn({ type: 'refresh', token: second.token }, signal)
    assert.equal(ready.authenticated, true)
    assert.equal(web.connected(), false)
    await web.verify(signal, true)
    assert.equal(web.connected(), true)
    info.status = 403
    await assert.rejects(web.canvas({ type: 'open', url }, signal), { code: 'BLOCKED' })
    assert.equal(web.connected(), true)
    web.invalidate()
    await assert.rejects(web.verify(signal), { code: 'AUTH' })
  } finally { await web.close() }
})

test('链接输入支持整段 Markdown 和转义参数，拒绝额外说明中的网址', () => {
  assert.deepEqual(selection('[画板](' + url.replaceAll('&', '\\&') + ')'), selection(url))
  assert.throws(() => design('打开 [画板](' + url + ')'), { code:'DESIGN' })
})

test('先进入文件页，项目在同一页打开，右键重新读取所有选区，缺项时禁止下载', async t => {
  const requests = []
  const signal = AbortSignal.timeout(4000)
  const info = { url:'https://www.figma.com/files/recent', workspace:true, ready:false, ids:[] }
  const web = webSession(new Map(), {
    async page(address) {
      assert.equal(address, 'https://www.figma.com/files')
      return {
        async evaluate(fn) { return fn.name === 'inspectPage' ? info : url },
        async send(action, params) {
          requests.push([action, params])
          assert.notEqual(action, 'Page.navigate')
          if (action === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
            if (params.button === 'left') {
              Object.assign(info, { url, ready:true, readonly:true, workspace:false, ids:['3:4'] })
            } else {
              assert.equal(params.button, 'right')
              info.ids.push('3:5')
              info.expected = 2
            }
          }
          return { data:'image' }
        },
        async close() {},
      }
    },
    async close() {},
  })
  t.after(() => web.close())
  const home = await web.canvas({ type:'home' }, signal)
  assert.equal(home.files, true)
  assert.deepEqual(home.urls, [])
  const click = { token:home.token, x:0.3, y:0.4 }
  const project = await web.canvas({ ...click, type:'click' }, signal)
  assert.equal(project.files, false)
  assert.equal(project.urls.length, 1)
  const selected = await web.canvas({ ...click, type:'context' }, signal)
  assert.deepEqual(selected.urls.map(value => selection(value).nodeId), ['3:4', '3:5'])
  info.expected = 3
  const partial = await web.canvas({ ...click, type:'refresh' }, signal)
  assert.equal(partial.incomplete, true)
  assert.deepEqual(partial.urls, [])
  await web.canvas({ ...click, type:'close' }, signal)
  await assert.rejects(web.canvas({ ...click, type:'refresh' }, signal), { code:'STALE' })
})

test('切回工作区复用原网页和选区，闲置回收后只重开原设计，重新登录隔离旧画面', async t => {
  const opened = []
  const signal = AbortSignal.timeout(4000)
  const web = webSession(new Map(), {
    async page(address) {
      opened.push(address)
      return {
        async evaluate() { return { url:address, ready:true, ids:['3:4','3:5'] } },
        async send(action) {
          assert.equal(action, 'Page.captureScreenshot')
          return { data:'frame' }
        },
        async close() {},
      }
    },
    async close() {},
  })
  t.after(() => web.close())
  const workspace = createWorkspace()
  const first = workspace.resume(web.revision)
  assert.deepEqual(canvasRequest(first.view), { type:'home' })
  first.view = await web.canvas({ type:'open', url }, signal)
  first.mode = 'document'
  first.text = 'draft'
  const returned = workspace.resume(web.revision)
  assert.equal(returned.mode, 'document')
  assert.equal(returned.text, 'draft')
  const refreshed = await web.canvas(canvasRequest(returned.view), signal)
  assert.equal(refreshed.token, first.view.token)
  assert.deepEqual(refreshed.urls.map(value => selection(value).nodeId), ['3:4','3:5'])
  assert.equal(opened.length, 1)

  await web.canvas({ type:'close', token:refreshed.token }, signal)
  await assert.rejects(web.canvas(canvasRequest(refreshed), signal), { code:'STALE' })
  const reopened = await web.canvas(canvasRequest({ ...refreshed, token:undefined }), signal)
  assert.notEqual(reopened.token, refreshed.token)
  assert.deepEqual(opened, [design(url).url, design(url).url])
  assert.equal(canvasRequest({ layers:[], source:url }), undefined)
  web.invalidate()
  const next = workspace.resume(web.revision)
  assert.equal(next.view, undefined)
  assert.equal(next.text, undefined)
  first.view = reopened
  assert.equal(workspace.resume(web.revision).view, undefined)
  workspace.clear()
  assert.notEqual(workspace.resume(web.revision), next)
})

test('直接下载全部资源，按格式保存只写选中内容，单图不覆盖完整快照索引', async t => {
  const root = await mkdtemp(join(tmpdir(), 'figma-outputs-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const signal = new AbortController().signal
  const source = { mode:'plugin', ...selection(url) }
  const data = { document:doc, preview:'iVBORw0KGgo=', frame:'<svg />',
    icons:[{ nodeId:'3:7', svg:'<svg />' }], assets:[{ nodeId:'3:8', png:'iVBORw0KGgo=' }] }
  const save = formats => saveSnapshot(root, { source:{ ...source, formats }, data }, signal)
  const full = await save()
  assert.deepEqual((await readdir(full.directory)).sort(), ['assets','frame.json','frame.svg','icons','preview.png','resources.json'])
  const image = await save(['png'])
  assert.equal(image.resourcesPath, null)
  assert.deepEqual(await readdir(image.directory), ['preview.png'])
  assert.deepEqual(image.warnings, [])
  assert.equal(JSON.parse(await readFile(join(dirname(image.directory), 'latest.json'))).resources, full.id + '/resources.json')
  const index = await save(['json'])
  assert.deepEqual((await readdir(index.directory)).sort(), ['frame.json','resources.json'])
  assert.deepEqual((await readdir((await save(['svg'])).directory)), ['frame.svg'])
  assert.deepEqual((await readdir((await save(['assets'])).directory)).sort(), ['assets','icons'])
  await assert.rejects(save([]), { code:'FORMAT' })
  await assert.rejects(save(['unknown']), { code:'FORMAT' })
})

test('已连接后重启须再次验证文件页，断开后停止后台恢复', async () => {
  const storage = new Map()
  const signal = new AbortController().signal
  const browser = {
    async page() { return { evaluate:async () => ({ url:'https://www.figma.com/files', workspace:true }), async close() {} } },
    async close() {},
  }
  const first = webSession(storage, browser)
  await first.signIn({ type:'start' }, signal)
  await first.verify(signal, true)
  const revision = first.revision
  await first.verify(signal)
  assert.equal(first.revision, revision)
  await first.close()
  const second = webSession(storage, browser)
  assert.notEqual(second.revision, revision)
  assert.equal(second.connected(), false)
  await second.verify(signal)
  assert.equal(second.connected(), true)
  second.invalidate()
  await assert.rejects(second.verify(signal), { code:'AUTH' })
  await second.close()
})

test('点击 Google 仅请求确认，取消、过期会话、重复确认和自动刷新均不会新开窗口', async t => {
  let launches = 0
  const manual = { closed:false }
  const web = webSession(new Map(), {
    async page(url, signal, interactive) {
      assert.equal(interactive, true)
      assert.equal(new URL(url).pathname, '/files')
      const workspace = manual.closed
      return {
        async evaluate(fn) {
          if (fn.name === 'isGoogleSignIn') return true
          return { url, workspace, loggedOut:!workspace }
        },
        async send(action) { assert.equal(action, 'Page.captureScreenshot'); return { data:'image' } },
        async close() {},
      }
    },
    async manualLogin() { launches++; return manual },
    async close() {},
  })
  t.after(() => web.close())
  const signal = AbortSignal.timeout(3000)
  const { token } = await web.signIn({ type:'start' }, signal)
  const send = (type, confirmation) => web.signIn({ type, token, confirmation, x:0.5, y:0.3 }, signal)
  await assert.rejects(send('confirmGoogle'), { code:'STALE' })
  const first = await send('click')
  assert.ok(first.confirmation)
  assert.equal((await send('refresh')).confirmation, first.confirmation)
  await send('cancelGoogle')
  await assert.rejects(send('confirmGoogle', first.confirmation), { code:'STALE' })
  const next = await send('click')
  await assert.rejects(send('confirmGoogle', first.confirmation), { code:'STALE' })
  assert.equal(launches, 0)
  assert.equal((await send('confirmGoogle', next.confirmation)).manual, true)
  await assert.rejects(send('confirmGoogle', next.confirmation), { code:'STALE' })
  assert.equal((await send('refresh')).manual, true)
  assert.equal(web.connected(), false)
  manual.closed = true
  assert.equal((await send('refresh')).authenticated, true)
  await web.verify(signal, true)
  assert.equal(web.connected(), true)
  assert.equal(launches, 1)
})

test('画布与登录使用无窗口进程内的活动页，后台复查不会切换用户正在看的网页', async t => {
  const storage = new Map([['resumeSession', true]])
  const flags = []
  const web = webSession(storage, {
    async page(url, signal, interactive = false) {
      flags.push(interactive)
      return { async evaluate() { return { url, workspace:true, ready:false, ids:[] } },
        async send() { return { data:'image' } }, async close() {} }
    },
    async close() {},
  })
  t.after(() => web.close())
  const signal = AbortSignal.timeout(3000)
  await web.verify(signal)
  await web.canvas({ type:'home' }, signal)
  await web.canvas({ type:'open', url }, signal)
  assert.deepEqual(flags, [false, true, true])
})

test('离开后恢复专用窗口，自动刷新不退出，手动返回只发一次退出请求，验证后才连接', async t => {
  let exits = 0, opens = 0
  const manual = { closed:false, async finish() { exits++; return true } }
  const signal = AbortSignal.timeout(3000)
  const web = webSession(new Map(), {
    pendingLogin:() => manual.closed ? undefined : manual,
    async page(url) {
      opens++
      assert.equal(url, 'https://www.figma.com/files')
      assert.equal(manual.closed, true)
      return { async evaluate() { return { url, workspace:true } }, async close() {} }
    },
    async close() {},
  })
  t.after(() => web.close())
  const first = await web.signIn({ type:'start' }, signal)
  assert.equal(first.manual, true)
  await web.signIn({ type:'close', token:first.token }, signal)
  const second = await web.signIn({ type:'start' }, signal)
  const request = type => web.signIn({ type, token:second.token }, signal)
  await assert.rejects(web.signIn({ type:'finishGoogle', token:first.token }, signal), { code:'STALE' })
  await request('refresh')
  assert.equal(exits, 0)
  assert.equal(opens, 0)
  assert.equal((await request('finishGoogle')).returning, true)
  await request('finishGoogle')
  assert.equal(exits, 1)
  await assert.rejects(web.verify(signal, true), { code:'AUTH' })
  manual.closed = true
  assert.equal((await request('refresh')).authenticated, true)
  assert.equal(opens, 1)
  await web.verify(signal, true)
  assert.equal(web.connected(), true)
})

test('已有网页登录直接验证项目页，拒绝把等待退出或空壳页面当作已登录', async t => {
  const signal = AbortSignal.timeout(3000)
  let ready = false
  const web = webSession(new Map(), {
    async page(url) {
      assert.equal(url, 'https://www.figma.com/files')
      return {
        async evaluate() { return { url, workspace:ready } },
        async send() { return { data:'loading' } },
        async close() {},
      }
    },
    async close() {},
  })
  t.after(() => web.close())
  const start = await web.signIn({ type:'start' }, signal)
  await assert.rejects(web.verify(signal, true), { code:'AUTH' })
  ready = true
  const result = await web.signIn({ type:'refresh', token:start.token }, signal)
  assert.equal(result.authenticated, true)
  await web.verify(signal, true)
  assert.equal(web.connected(), true)
})

test('项目双击只使用站点新页，拒绝时保留列表，下一次可以打开其他设计', async t => {
  const signal = AbortSignal.timeout(6000)
  const closed = [], clicks = [], visits = []
  const home = { url:'https://www.figma.com/files/recent', workspace:true, ids:[] }
  const other = { type:'page', targetId:'job', openerId:'other', url }
  const targets = [other]
  const instance = {
    async call(method) {
      assert.equal(method, 'Target.getTargets')
      return { targetInfos:targets }
    },
  }
  function tab(targetId, info) {
    return {
      instance, targetId,
      async evaluate(fn) { assert.equal(fn.name, 'inspectPage'); return info },
      async send(method, params) {
        assert.notEqual(method, 'Page.navigate')
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
          clicks.push(params.clickCount)
          if (params.clickCount === 2) targets.push({ type:'page', openerId:targetId, targetId:'design' + clicks.length, url })
        }
        return { data:targetId }
      },
      async close() {
        closed.push(targetId)
        const index = targets.findIndex(item => item.targetId === targetId)
        if (index >= 0) targets.splice(index, 1)
      },
    }
  }
  const web = webSession(new Map(), {
    async page(address) {
      if (address === 'https://www.figma.com/files') return tab('files', home)
      assert.equal(address, design(url).url)
      return tab('link', { url:address, status:403, gatewayBlocked:true })
    },
    async attachProject(page, target) {
      assert.equal(target.openerId, page.targetId)
      assert.equal(target.url, url)
      visits.push(target.targetId)
      return tab(target.targetId, { url, status:visits.length === 1 ? 403 : 200, ready:true, ids:['3:4'] })
    },
    async close() {},
  })
  t.after(() => web.close())
  const { token } = await web.canvas({ type:'home' }, signal)
  const click = double => web.canvas({ type:'click', token, double, x:0.3, y:0.4 }, signal)
  const refresh = () => web.canvas({ type:'refresh', token }, signal)
  assert.equal((await click(false)).files, true)
  await assert.rejects(click(true), { code:'BLOCKED' })
  assert.equal((await refresh()).image, 'files')
  assert.deepEqual(closed, ['design2'])
  await assert.rejects(web.canvas({ type:'open', url }, signal), { code:'GATEWAY_BLOCKED', source:design(url).url })
  assert.equal((await refresh()).files, true)
  await click(false)
  assert.equal((await click(true)).image, 'design4')
  assert.equal((await refresh()).files, false)
  assert.deepEqual(clicks, [1,2,1,2])
  assert.deepEqual(visits, ['design2','design4'])
  assert.deepEqual(closed, ['design2','link','files'])
  assert.deepEqual(targets[0], other)
})

test('多个页面共享登录但不抢占，刷新和关闭只影响自己的会话', async t => {
  const closed = []
  const signal = AbortSignal.timeout(4000)
  let counter = 0
  const pause = Promise.withResolvers()
  const started = Promise.withResolvers()
  const web = webSession(new Map(), {
    async page(address) {
      const index = ++counter
      let reads = 0
      return {
        async evaluate() {
          if (index === 1 && ++reads === 2) {
            started.resolve()
            await pause.promise
          }
          return { url:address, workspace:index === 1, ready:index !== 1, ids:[] }
        },
        async send() { return { data:'tab' + index } },
        async close() { closed.push(index) },
      }
    },
    async close() {},
  })
  t.after(() => web.close())
  const first = await web.canvas({ type:'home' }, signal)
  const refresh = page => web.canvas({ type:'refresh', token:page.token }, signal)
  const pending = refresh(first)
  await started.promise
  const second = await web.canvas({ type:'open', url }, signal)
  assert.notEqual(first.token, second.token)
  assert.equal(second.source, design(url).url)
  assert.equal((await refresh(second)).image, 'tab2')
  await assert.rejects(refresh(first), { code:'BUSY' })
  const leaving = new AbortController()
  const cancelled = web.canvas(canvasRequest(first), leaving.signal)
  leaving.abort()
  const returning = web.canvas(canvasRequest(first), signal)
  assert.deepEqual(closed, [])
  await web.canvas({ type:'close', token:second.token }, signal)
  await assert.rejects(refresh(second), { code:'STALE' })
  pause.resolve()
  assert.equal((await pending).image, 'tab1')
  await assert.rejects(cancelled, { name:'AbortError' })
  assert.equal((await returning).token, first.token)
  assert.equal((await refresh(first)).image, 'tab1')
  assert.deepEqual(closed, [2])
  await web.canvas({ type:'home' }, signal)
  web.invalidate()
  await assert.rejects(refresh(first), { code:'STALE' })
  assert.deepEqual(closed, [2,1,3])
})

test('关闭或断开后迟到的截图不能重新激活页面', async t => {
  const pause = Promise.withResolvers()
  const started = Promise.withResolvers()
  let closed = 0
  const web = webSession(new Map(), {
    async page(url) {
      return {
        async evaluate() { return { url, workspace:true, ids:[] } },
        async send() { started.resolve(); await pause.promise; return { data:'image' } },
        async close() { closed++ },
      }
    },
    async close() {},
  })
  t.after(() => web.close())
  const pending = web.canvas({ type:'home' }, AbortSignal.timeout(4000))
  await started.promise
  web.invalidate()
  pause.resolve()
  await assert.rejects(pending, { code:'STALE' })
  assert.equal(closed, 1)
})

test('项目列表在隐藏标签里只发打开事件时，设计只打开一次，不转发分享参数', async t => {
  const signal = AbortSignal.timeout(6000)
  const tabs = [], closed = []
  let pending
  const browser = {
    async page(address) {
      tabs.push(address)
      const files = address.endsWith('/files')
      return {
        instance:{ async call(method) {
          assert.equal(method, 'Target.getTargets')
          return { targetInfos:[] }
        } },
        targetId:'sample' + tabs.length,
        takeProject() { const result = pending; pending = undefined; return result },
        async evaluate() {
          return { url:address, ids:files ? [] : ['3:4'], ready:!files, workspace:files }
        },
        async send(method, event) {
          if (method === 'Input.dispatchMouseEvent' && event.type === 'mouseReleased' && event.clickCount === 2) pending = url
          return { data:files ? 'list' : 'design' }
        },
        async close() { closed.push(address) },
      }
    },
    async close() {},
  }
  const web = webSession(new Map(), browser)
  t.after(() => web.close())
  const { token } = await web.canvas({ type:'home' }, signal)
  pending = 'https://example.invalid/design/Other'
  await assert.rejects(web.canvas({ type:'refresh', token }, signal), { code:'DESIGN' })
  assert.equal(tabs.length, 1)
  const click = { token, type:'click', x:0.3, y:0.4 }
  assert.equal((await web.canvas(click, signal)).files, true)
  const opened = await web.canvas({ ...click, double:true }, signal)
  assert.equal(opened.image, 'design')
  assert.equal(opened.source, design(url).url)
  assert.equal((await web.canvas({ type:'refresh', token }, signal)).image, 'design')
  assert.deepEqual(tabs, ['https://www.figma.com/files', design(url).url])
  assert.deepEqual(closed, [tabs[0]])
})


test('页面链接不进入导出，补入同页多选后移除占位并保留其他版本', async t => {
  const page = selection(url)
  const state = {url,ready:true,readonly:true,ids:[],expected:null,singlePanel:true,pageIds:[page.nodeId]}
  const signal = AbortSignal.timeout(4000)
  const web = webSession(new Map(), {
    async page() {
      return { async evaluate() { return { ...state } }, async send() { return {data:'image'} },
        instance:{ closed:true }, async close() {} }
    }, async close() {},
  })
  t.after(()=>web.close())
  const frame = await web.canvas({type:'open',url},signal)
  assert.deepEqual(frame.urls,[])
  await assert.rejects(web.capture(page,signal),{code:'PAGE_LINK'})
  const other = page.url.replace('version-id=2','version-id=7')
  const input = {rows:[{url:page.url},{url:other}],files:[],skipped:0}
  const pending = mergePlan(input,{urls:[],files:[page.url],skipped:1})
  assert.deepEqual(pending.rows,[{url:other}])
  const links = [1,2,3,4,5,6].map(id=>page.url.replace('3-4','8-'+id)+'&page-id=3-4')
  for (const plan of [input,pending]) {
    const result = mergePlan(plan,{urls:[...links,links[0]]})
    assert.equal(result.rows.length,7)
    assert.equal(result.rows[0].url,other)
    assert.equal(result.files.length,0)
    assert.equal(result.skipped,0)
  }
})

// 展开画板时，Figma 也会把组件标为 aria-selected。只有直接选中的行带有根标记。
function highlightedLayer(id, direct, level = 0) {
  const attrs = { 'aria-level':String(level), 'aria-selected':'true', 'data-fpl-selected':'true' }
  if (direct) attrs['data-fpl-selected-root'] = 'true'
  const element = { getAttribute:key => key === 'data-testid' ? id + '-layers-panel-row' : null }
  return {
    getAttribute:key => attrs[key] ?? null,
    closest(selector) { return selector.includes('role') ? this : null },
    querySelector:() => element,
  }
}

test('网页框选只加入三个直接选中的画板，保留主动点选的深层组件', async t => {
  let rows = [highlightedLayer('8:1',true),highlightedLayer('8:4',false,1),
    highlightedLayer('8:5',false,2),highlightedLayer('8:2',true),highlightedLayer('8:3',true)]
  const document = { title:'Demo', body:{innerText:'3 Selected'}, querySelector:key => key === 'canvas' ? {} : null,
    querySelectorAll:key => key.includes('row') && !key.includes('page-row') ? rows : [] }
  const ctx = {document,location:new URL(url),performance:{getEntriesByType:()=>[]}}
  const web = webSession(new Map(), {
    async page() {
      return {
        evaluate(fn,input) {return runInNewContext('('+fn.toString()+')(input)',{...ctx,input})},
        async send() {return {data:'image'}}, async close() {},
      }
    }, async close() {},
  })
  t.after(()=>web.close())
  const signal = AbortSignal.timeout(3000)
  const frame = await web.canvas({type:'open',url},signal)
  const ids = result => Array.from(result.urls,link=>selection(link).nodeId)
  assert.deepEqual(ids(frame),['8:1','8:2','8:3'])
  assert.deepEqual(ids(await web.canvas({type:'selection',token:frame.token},signal)),['8:1','8:2','8:3'])
  document.body.innerText = ''
  rows = [highlightedLayer('8:5',true,2),highlightedLayer('8:6',false,3)]
  assert.deepEqual(ids(await web.canvas({type:'refresh',token:frame.token},signal)),['8:5'])
})

test('长列表优先补读选区附近的画板，不能用两个继承高亮的子层凑齐数量', async () => {
  const list = {scrollTop:500000,scrollHeight:1000000,clientHeight:100,isConnected:true}
  const panel = {parentElement:list,scrollHeight:1000000,clientHeight:1000000,isConnected:true,
    querySelectorAll() {
      const offset=list.scrollTop-500000
      if (offset>0 && offset<100) return [highlightedLayer('8:4',false,1),highlightedLayer('8:2',true)]
      if (offset<0 && offset>-100) return [highlightedLayer('8:3',true)]
      return [highlightedLayer('8:4',false,1),highlightedLayer('8:5',false,2)]
    }}
  let elapsed=0
  const ctx = {document:{querySelector:()=>panel},location:{href:url},getComputedStyle:()=>({overflowY:'auto'}),
    Date:{now:()=>elapsed},setTimeout:fn=>{elapsed+=100;fn()},input:{url,expected:3,ids:['8:1']}}
  const result = await runInNewContext('('+collectSelection.toString()+')(input)',ctx)
  assert.deepEqual(Array.from(result).sort(),['8:1','8:2','8:3'])
  assert.equal(list.scrollTop,500000)
})

test('虚拟列表滚动补读第六项，数量不足时拒绝部分结果并恢复位置', async () => {
  const list = {scrollTop:125,scrollHeight:800,clientHeight:100,isConnected:true}
  const panel = {parentElement:list,scrollHeight:800,clientHeight:800,isConnected:true,
    querySelectorAll:()=>list.scrollTop<300?[]:[highlightedLayer('8:6',true)]}
  const ctx = {document:{querySelector:()=>panel},location:{href:url},getComputedStyle:()=>({overflowY:'auto'}),
    setTimeout:fn=>fn(),input:{url,expected:6,ids:['8:1','8:2','8:3','8:4','8:5']}}
  const read = () => runInNewContext('('+collectSelection.toString()+')(input)',ctx)
  assert.deepEqual(Array.from(await read()),[...ctx.input.ids,'8:6'])
  assert.equal(list.scrollTop,125)
  ctx.input.expected=7
  assert.equal((await read()).length,0)
  assert.equal(list.scrollTop,125)
})

test('内置网页提交前重新核对部分选区和页面归属，选区变化时禁止下载', async t => {
  const state = {url,ready:true,readonly:true,pageId:'3:4',pageIds:['3:4'],ids:['8:1'],expected:2}
  const signal = AbortSignal.timeout(3000)
  let changed=false
  const web = webSession(new Map(), {
    async page() {
      return {
        async evaluate(fn) {
          if (fn===collectSelection) {
            if (changed) state.ids=['8:3']
            return ['8:1','8:2']
          }
          return {...state}
        },
        async send() {return {data:'image'}}, async close() {},
      }
    },async close() {},
  })
  t.after(()=>web.close())
  const initial=await web.canvas({type:'open',url},signal)
  assert.equal(initial.incomplete,true)
  assert.deepEqual(initial.urls,[])
  const read=()=>web.canvas({type:'selection',token:initial.token},signal)
  const result=await read()
  assert.deepEqual(result.urls.map(link=>selection(link).nodeId),['8:1','8:2'])
  assert.equal(new URL(result.urls[0]).searchParams.get('page-id'),'3-4')
  changed=true
  await assert.rejects(read(),{code:'INCOMPLETE'})
})

test('图层行不在视口时仅在单选属性面板就绪后采用链接，不能把多选或旧链接当作单选', async t => {
  const signal = AbortSignal.timeout(3000)
  const state = { url, ready:true, readonly:true, ids:[], expected:null, singlePanel:false }
  const web = webSession(new Map(), {
    async page() {
      return { async evaluate() { return { ...state } }, async send() { return { data:'image' } }, async close() {} }
    },
    async close() {},
  })
  t.after(() => web.close())
  const opened = await web.canvas({ type:'open', url }, signal)
  const refresh = () => web.canvas({ type:'refresh', token:opened.token }, signal)
  assert.deepEqual(opened.urls, [])
  state.singlePanel = true
  assert.deepEqual((await refresh()).urls, [selection(url).url])
  state.expected = 2
  assert.equal((await refresh()).incomplete, true)
  assert.deepEqual((await refresh()).urls, [])
  state.ids = ['3:5']
  assert.deepEqual((await refresh()).urls, [])
  state.ids = ['3:5','3:6']
  assert.deepEqual((await refresh()).urls.map(link => selection(link).nodeId), ['3:5','3:6'])
  Object.assign(state, { ids:[], expected:null, url:'https://www.figma.com/design/Demo' })
  assert.deepEqual((await refresh()).urls, [])
})


test('连续滚动合并距离，缩放、平移及离散操作分别排队，框选保留起点和末次移动', () => {
  const wheel = { type:'wheel', x:0.2, y:0.1, dx:0, dy:0 }
  for (let i = 1; i <= 100; i++) {
    assert.ok(mergeMotion(wheel, { type:'wheel', x:i / 100, y:0.5, dx:-2, dy:10 }))
  }
  assert.deepEqual(wheel, { type:'wheel', x:1, y:0.5, dx:-200, dy:1000 })
  for (const other of [{ ...wheel, zoom:true }, { ...wheel, pan:true }, { type:'context' }, { type:'refresh' }]) {
    assert.equal(mergeMotion(wheel, other), false)
  }
  const start = { type:'drag', phase:'start', x:0.2, y:0.4, endX:0.3, endY:0.5 }
  assert.ok(mergeMotion(start, { type:'drag', phase:'move', endX:0.6, endY:0.7 }))
  assert.deepEqual(start, { type:'drag', phase:'start', x:0.2, y:0.4, endX:0.6, endY:0.7 })
  assert.equal(mergeMotion(start, { type:'drag', phase:'end' }), false)
  assert.equal(mergeMotion(start, { type:'drag', phase:'cancel' }), false)
})

test('滚动按屏幕倍率校正，平移使用视口距离，手势结束恢复清晰画面', async t => {
  const signal = AbortSignal.timeout(3000)
  const mouse = [], shots = []
  let active = false, available = true
  const info = { url, ready:true, readonly:true, ids:['3:4'] }
  const web = webSession(new Map(), {
    async page() {
      return {
        wheelScale:2, async evaluate() { return info },
        async startMotion() { active = true },
        stopMotion() { active = false },
        takeMotion() { if (active && available) return 'motion' },
        async send(action, input) {
          if (action === 'Input.dispatchMouseEvent') mouse.push(input)
          if (action === 'Page.captureScreenshot') shots.push(input.quality)
          return { data:'still' }
        },
        async close() {},
      }
    }, async close() {},
  })
  t.after(() => web.close())
  const { token } = await web.canvas({ type:'open', url }, signal)
  const wheel = { type:'wheel', token, x:0.2, y:0.5, dx:12, dy:-1200, zoom:true }
  assert.equal((await web.canvas(wheel, signal)).image, 'motion')
  assert.deepEqual([mouse[0].deltaX, mouse[0].deltaY, mouse[0].modifiers], [6,-600,2])
  assert.deepEqual(shots, [85])
  available = false
  const pan = await web.canvas({ ...wheel, pan:true, zoom:false, dx:0.25, dy:-0.5 }, signal)
  assert.equal(pan.image, 'still')
  assert.deepEqual([mouse[1].deltaX, mouse[1].deltaY, mouse[1].modifiers], [180,-230,0])
  const settled = await web.canvas({ type:'refresh', token }, signal)
  assert.equal(active, false)
  assert.equal(settled.urls.length, 1)
  assert.deepEqual(shots, [85,65,85])
  await assert.rejects(web.canvas({ ...wheel, dy:Infinity }, signal), { code:'PAGE' })
  info.url = 'https://example.invalid/'
  await assert.rejects(web.canvas(wheel, signal), { code:'ORIGIN' })
  assert.equal(mouse.length, 2)
})

test('只读画布按住时持续框选，取消、松手和异常均释放，禁止对可编辑内容发起拖动', async t => {
  const signal = AbortSignal.timeout(3000)
  const mouse = []
  const info = { url, ready:true, readonly:false, ids:[] }
  const web = webSession(new Map(), {
    async page() {
      return {
        async evaluate() { return info },
        async send(action, params) {
          if (action === 'Input.dispatchMouseEvent') mouse.push(params)
          return { data:'image' }
        },
        async close() {},
      }
    }, async close() {},
  })
  t.after(() => web.close())
  const { token } = await web.canvas({ type:'open', url }, signal)
  const drag = (phase, endX = 0.6) => web.canvas({ type:'drag', token, phase, x:0.3, y:0.4, endX, endY:0.7 }, signal)
  await assert.rejects(drag('start'), { code:'DRAG' })
  assert.equal(mouse.length, 0)
  info.readonly = true
  await drag('start')
  await drag('move', 0.8)
  assert.deepEqual(mouse.map(m => m.type), ['mouseMoved','mousePressed','mouseMoved','mouseMoved'])
  assert.equal(mouse.at(-1).buttons, 1)
  await drag('end', 0.8)
  assert.equal(mouse.at(-1).type, 'mouseReleased')
  assert.equal(mouse.at(-1).x, 1152)
  await drag('start')
  await drag('cancel')
  assert.equal(mouse.at(-1).type, 'mouseReleased')
  await drag('start')
  await assert.rejects(drag('move', 9), { code:'PAGE' })
  assert.equal(mouse.at(-1).type, 'mouseReleased')
  assert.equal(mouse.filter(m => m.type === 'mouseReleased').length, 3)
  await drag('start')
  await web.canvas({ type:'refresh', token }, signal)
  assert.equal(mouse.at(-1).buttons, 1)
  await web.canvas(canvasRequest({ token }), signal)
  assert.equal(mouse.at(-1).type, 'mouseReleased')
})
