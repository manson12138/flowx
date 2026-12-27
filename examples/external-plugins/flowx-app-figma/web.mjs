import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { engine, screen } from './engine.mjs'
import { design, selection, nodeUrl, CaptureError, exportFormats } from './client.modules/design.js'

// 图层列表会按滚动位置虚拟化。只在有单选属性面板时才允许用当前设计链接补全一行。
function inspectPage(mode) {
  // 连续滚动只需先确认站点和登录页。操作后仍按完整检查结果更新选区和权限。
  if (mode === 'wheel') {
    const status = performance.getEntriesByType('navigation')[0]?.responseStatus
    if (status !== 403) return { url:location.href, status,
      loggedOut:/^\/(?:login|signup)/.test(location.pathname) || Boolean(document.querySelector('input[type=password]')) }
  }
  // 多选时地址栏经常只保留页面 ID。页面导航和图层列表的 ID 不能互相替代。
  const pages = [...document.querySelectorAll('[data-page-row-id]')]
  const pageIds = pages.map(row => row.getAttribute('data-page-row-id'))
  const pageId = pages.find(row => row.querySelector('button[aria-current]:not([aria-current="false"])'))?.getAttribute('data-page-row-id')
  const rows = [...document.querySelectorAll('[role="row"][aria-selected="true"],[data-selected="true"]')]
  const ids = new Set()
  for (const marked of rows) {
    const row = marked.closest('[role=row]') ?? marked
    // 展开画板后，子层也有 aria-selected。只认用户直接选中的行，不能按层级过滤嵌套选区。
    if (row.getAttribute('data-fpl-selected') === 'true' && row.getAttribute('data-fpl-selected-root') !== 'true') continue
    const element = row.closest('[data-testid$="-layers-panel-row"]') ?? row.querySelector('[data-testid$="-layers-panel-row"]')
    const id = element?.getAttribute('data-testid')?.split('-layers-panel-row')[0]
    if (id && /^I?\d+:\d+(;I?\d+:\d+)*$/.test(id)) ids.add(id)
  }
  const text = document.body?.innerText ?? ''
  const properties = document.querySelector('[data-testid="properties-inspection-panel"]')
  const exports = document.querySelector('[data-testid="export-inspection-panel"]')
  // 标签可能同时包含可见和无障碍两份标题，按独立行匹配。
  const readonly = [...document.querySelectorAll('[role=tab]')].some(e =>
    e.getAttribute('aria-selected') === 'true' && /^(properties|属性)$/im.test(e.innerText.trim()))
  const singlePanel = readonly && Boolean(properties?.getClientRects().length && exports?.getClientRects().length)
  const count = text.match(/(?:^|\n)(?:([\d,]+) (?:layers? |items? )?selected|已选(?:中|择)?\s*([\d,]+)\s*(?:个)?(?:图层|项)?)(?:\n|$)/i)
  const expected = count ? Number((count[1] || count[2]).replaceAll(',', '')) : null
  const loggedOut = /^(?:\/login|\/signup)/.test(location.pathname) ||
    Boolean(document.querySelector('input[type=password]')) || /log in to view|登录后查看/i.test(text)
  // 只认文件工作区加载后的导航控件。公开设计、空壳页面、登录跳转均不能证明已登录。
  const workspace = /^\/files(?:\/|$)/.test(location.pathname) && !loggedOut &&
    document.readyState !== 'loading' && Boolean(document.querySelector(
      'a[href^="/files/"], [data-testid*="file-browser"], [data-testid*="file_browser"], [data-testid*="account-menu"]'))
  const menu = [...document.querySelectorAll('[role=menu]')].find(node => node.getClientRects().length &&
    /copy|复制|select layer|选择图层/i.test(node.innerText))
  const area = menu?.getBoundingClientRect()
  // 只返回可见控件的几何信息，输入值始终留在 Figma 页面。
  const controls = []
  if (mode === 'login' && !workspace) {
    for (const element of document.querySelectorAll('input,button,a[href],[role=button]')) {
      const box = element.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0 || box.bottom < 0 || box.top >= innerHeight) continue
      const field = element.tagName === 'INPUT' && !['checkbox','radio','submit','button'].includes(element.type)
      controls.push({ field, active:field && element === document.activeElement,
        x:box.left / innerWidth, y:box.top / innerHeight, w:box.width / innerWidth, h:box.height / innerHeight })
    }
  }
  return { url: location.href, controls, menu: area ? { x: area.left / innerWidth, y: area.top / innerHeight,
    bottom: area.bottom / innerHeight, w: area.width / innerWidth } : null, title: document.title.replace(/\s+[–-]\s+Figma$/, ''), workspace, status: performance.getEntriesByType('navigation')[0]?.responseStatus,
    gatewayBlocked: /cloudfront/i.test(text) && /request (?:blocked|could not be satisfied)/i.test(text),
    ready: Boolean(document.querySelector('canvas')), loggedOut, ids: [...ids], expected,
    readonly, singlePanel, pageIds, pageId }
}

async function inspect(page, mode = 'full') {
  const info = await page.evaluate(inspectPage, mode)
  if (![ 'https://www.figma.com', 'https://figma.com' ].includes(URL.parse(info?.url)?.origin)) throw new CaptureError('ORIGIN')
  if (info.status === 401) throw new CaptureError('AUTH')
  if (info.status === 403) {
    const error = new CaptureError(info.gatewayBlocked ? 'GATEWAY_BLOCKED' : 'BLOCKED')
    // 只给当前用户提供站点的标准预览入口，不把分享参数、重定向地址或错误页正文带回面板。
    if (info.gatewayBlocked) {
      try { error.source = design(info.url).url } catch { /* 非设计页没有可预览的文件。 */ }
    }
    throw error
  }
  if (info.status === 429) throw new CaptureError('RATE')
  if (info.status >= 400) throw new CaptureError('ACCESS')
  if (info.ready && !info.loggedOut && info.singlePanel && !info.ids.length &&
      (info.expected == null || info.expected === 1)) {
    let target
    try { target = selection(info.url) } catch { /* 尚未生成有效选区链接。 */ }
    if (target && !info.pageIds?.includes(target.nodeId)) info.ids = [target.nodeId]
  }
  return info
}

// 只有主动加入或下载时才翻动虚拟列表。从当前选区向两侧补读，避免长列表从头扫描耗尽时限。
export async function collectSelection({ url, expected, ids }) {
  const panel = document.querySelector('[data-testid="objects-panel"]')
  let list = panel
  while (list && list !== document.body && (list.scrollHeight <= list.clientHeight ||
    !/auto|scroll/.test(getComputedStyle(list).overflowY))) list = list.parentElement
  if (!list?.clientHeight || list === document.body || location.href !== url) return []
  const original = list.scrollTop, found = new Set(ids), deadline = Date.now() + 12000
  const step = Math.max(1, Math.floor(list.clientHeight * 0.85))
  const end = list.scrollHeight - list.clientHeight
  function* positions() {
    for (let distance = 0; distance < Math.max(original, end - original); distance += step) {
      if (original + distance < end) yield Math.min(end, original + distance + step)
      if (original - distance > 0) yield Math.max(0, original - distance - step)
    }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 100))
  try {
    for (const top of positions()) {
      if (Date.now() >= deadline || location.href !== url || !panel.isConnected) break
      list.scrollTop = top
      await settle()
      for (const marked of panel.querySelectorAll('[role=row][aria-selected=true], [data-selected=true]')) {
        const row = marked.closest('[role=row]') ?? marked
        // 跨屏后可能只剩继承高亮的子层，必须与首屏使用同一直接选中条件。
        if (row.getAttribute('data-fpl-selected') === 'true' && row.getAttribute('data-fpl-selected-root') !== 'true') continue
        const element = row.closest('[data-testid$="-layers-panel-row"]') ?? row.querySelector('[data-testid$="-layers-panel-row"]')
        const id = element?.getAttribute('data-testid')?.match(/^(I?\d+:\d+(?:;I?\d+:\d+)*)-layers-panel-row$/)?.[1]
        if (id) found.add(id)
      }
      if (found.size >= expected) break
    }
    return found.size === expected && location.href === url && panel.isConnected ? [...found] : []
  } finally {
    if (list.isConnected && location.href === url) {
      list.scrollTop = original
      await settle()
    }
  }
}

const bounded = value => {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new CaptureError('PAGE')
  return value
}

// 输入只投递到插件自己创建的交互页，不接受外部脚本、任意地址或浏览器协议命令。
async function interact(page, input, info) {
  // 只转发用户主动粘贴到已聚焦输入框的文本，不读系统剪贴板。
  if (input.type === 'paste') {
    if (typeof input.text !== 'string' || input.text.length > 4096 ||
        !await page.evaluate(() => document.activeElement?.matches('input:not([disabled]),textarea:not([disabled])'))) {
      throw new CaptureError('PAGE')
    }
    await page.send('Input.insertText', { text: input.text })
    return
  }
  if (input.type === 'key') {
    const { key } = input
    if (typeof key !== 'string' || !key || key.length > 32) throw new CaptureError('PAGE')
    const codes = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Delete: 46 }
    if (Object.hasOwn(codes, key)) {
      for (const type of ['keyDown','keyUp']) {
        await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: codes[key],
          ...(key === 'Enter' && type === 'keyDown' && { text: '\r' }) })
      }
    } else if (Array.from(key).length === 1) await page.send('Input.insertText', { text: key })
    return
  }
  const x = bounded(input.x) * screen.width, y = bounded(input.y) * screen.height
  const mouse = (type, params) => page.send('Input.dispatchMouseEvent', { type, x, y, ...params })
  if (input.type === 'wheel') {
    // 位移已在前端合并。保留大于单次滚动的距离，限制单次请求的最大范围。
    const delta = (value, size) => {
      if (!Number.isFinite(value)) throw new CaptureError('PAGE')
      const distance = input.pan ? value * size : value
      return Math.max(-size * 8, Math.min(distance, size * 8)) / (page.wheelScale ?? 1)
    }
    await mouse('mouseWheel', { deltaX:delta(input.dx, screen.width), deltaY:delta(input.dy, screen.height),
      modifiers:input.zoom ? 2 : 0 })
    return
  }
  const context = input.type === 'context' && info.ready && !info.workspace
  if (!context && input.type !== 'click') throw new CaptureError('PAGE')
  const button = { button: context ? 'right' : 'left', clickCount: input.double && info.workspace ? 2 : 1, modifiers: input.shift ? 8 : 0 }
  await mouse('mouseMoved')
  await mouse('mousePressed', { ...button, buttons: context ? 2 : 1 })
  await mouse('mouseReleased', button)
}

// 框选跨请求保持按键，按面板隔离。失焦、取消或请求出错时在最后一个已验证的位置释放。
async function releaseDrag(view) {
  const button = view.drag
  if (!button) return
  view.drag = undefined
  await view.page.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...button, buttons:0 })
}

async function dragSelection(view, input, info) {
  if (input.phase === 'cancel') return releaseDrag(view)
  if (!['start','move','end'].includes(input.phase)) throw new CaptureError('PAGE')
  if (input.phase !== 'start' && !view.drag) return
  if (!info.ready || info.workspace || !info.readonly) throw new CaptureError('DRAG')
  const x = bounded(input.endX) * screen.width, y = bounded(input.endY) * screen.height
  if (input.phase === 'start') {
    await releaseDrag(view)
    const start = { x:bounded(input.x) * screen.width, y:bounded(input.y) * screen.height }
    await view.page.send('Input.dispatchMouseEvent', { type:'mouseMoved', ...start })
    view.drag = { ...start, button:'left', clickCount:1, modifiers:input.shift ? 8 : 0 }
    await view.page.send('Input.dispatchMouseEvent', { type:'mousePressed', ...view.drag, buttons:1 })
  }
  if (x !== view.drag.x || y !== view.drag.y) {
    view.drag = { ...view.drag, x, y }
    await view.page.send('Input.dispatchMouseEvent', { type:'mouseMoved', ...view.drag, buttons:1 })
  }
  if (input.phase === 'end') await releaseDrag(view)
}

// 只通过网页向当前查看者提供的导出控件下载。没有导出权限时不尝试读取私有文件数据。
export function control({ action, format, added }) {
  const visible = element => element?.getClientRects().length && !element.disabled
  const panel = document.querySelector('[data-testid="export-inspection-panel"]')
  if (!visible(panel)) return false
  const candidates = selector => [...panel.querySelectorAll(selector)].filter(visible)
  const label = e => (e.getAttribute('aria-label') || e.title || e.innerText || '').trim()
  const buttons = candidates('button, [role=button]')
  // 英文面板的操作按钮可能只有 Export，也可能直接拼接图层名。避开折叠器和配置菜单。
  const output = buttons.filter(e => e.getAttribute('aria-expanded') == null &&
    /^(?:Export|导出)/i.test(label(e)) && !/^(?:export (?:settings?|options?)|导出设置)$/i.test(label(e)))
  const formatControls = candidates('[role=combobox],button').filter(e => /^(SVG|PNG|JPG|PDF|WEBP)$/i.test(e.innerText?.trim()))
  const choose = formatControls.length === 1 ? formatControls[0] : undefined
  if (action === 'details') {
    // 阴影等效果可能扩大导出边界。画板尺寸采用只读属性值，原始 SVG 尺寸仍保留在 attributes。
    const properties = document.querySelector('[data-testid="properties-inspection-panel"]')
    const details = {}
    if (!visible(properties)) return details
    for (const row of properties.querySelectorAll('[data-testid="inspectionPropertyRow"]')) {
      const name = row.querySelector('[data-testid="inspectionPropertyName"]')?.innerText.trim()
      const value = row.querySelector('[data-testid="inspectionPropertyValue"]')?.innerText.trim()
      const size = value?.match(/^([\d.]+)\s*px$/i)
      if (!size || !Number.isFinite(Number(size[1]))) continue
      if (/^(width|宽度)$/i.test(name)) details.width = Number(size[1])
      if (/^(height|高度)$/i.test(name)) details.height = Number(size[1])
    }
    const name = output.length === 1 && output[0].innerText.trim().match(/^(?:Export|导出)\s*(.+)$/i)
    if (name) details.name = name[1].trim()
    return details
  }
  if (action === 'setup') {
    // 重复添加会让单文件变成 ZIP，且可能改动用户已有的导出项。
    if (choose && output.length === 1) return 'ready'
    if (formatControls.length || added) return 'wait'
    const create = buttons.find(e => /^(add export settings?|添加导出设置)$/i.test(label(e)))
    const expand = buttons.find(e => /^(export|导出)$/i.test(label(e)) && e.getAttribute('aria-expanded') === 'false')
    if (!(create || expand)) return 'none'
    ;(expand || create).click()
    return expand ? 'wait' : 'added'
  }
  if (action === 'format') {
    if (!choose) return false
    if (choose.innerText.trim().toLowerCase() === format) return 'ready'
    choose.click()
    return 'choose'
  }
  if (action === 'choose') {
    // 格式菜单挂在页面浮层中，不能限定在属性面板内部。
    const item = [...document.querySelectorAll('[role=option],[role=menuitem]')].find(e =>
      visible(e) && label(e).toLowerCase() === format)
    if (!item) return false
    item.click()
    return true
  }
  if (action === 'download' && output.length === 1 && choose?.innerText.trim().toLowerCase() === format) {
    output[0].click()
    return true
  }
  return false
}

async function download(page, directory, format, signal) {
  const choose = await page.evaluate(control, { action: 'format', format })
  if (!choose) return null
  if (choose === 'choose') {
    await pause(220, undefined, { signal })
    if (!await page.evaluate(control, { action: 'choose', format })) return null
    await pause(250, undefined, { signal })
  }
  let guid, complete
  const { frameTree } = await page.send('Page.getFrameTree')
  const listener = event => {
    const data = event.params
    if (event.method === 'Browser.downloadWillBegin' && data.frameId === frameTree.frame.id &&
      data.suggestedFilename.toLowerCase().endsWith('.' + format) && /^[\da-f-]+$/i.test(data.guid)) guid = data.guid
    if (event.method === 'Browser.downloadProgress' && guid && data.guid === guid) complete = data.state === 'completed'
  }
  page.instance.events.add(listener)
  try {
    if (!await page.evaluate(control, { action: 'download', format })) return null
    for (let i = 0; !complete && i < 130; i++) await pause(150, undefined, { signal })
    if (!complete) return null
    const path = join(directory, guid)
    if ((await stat(path)).size > 48 * 1024 * 1024) throw new CaptureError('SIZE')
    return await readFile(path, { encoding: format === 'svg' ? 'utf8' : 'base64', signal })
  } finally {
    page.instance.events.delete(listener)
  }
}

// SVG 只按 XML 读取，不执行脚本，不把 SVG 插入 Flowx 页面。明确标注网页可见数据的范围。
function vectorTree({ svg, id }) {
  const xml = new DOMParser().parseFromString(svg, 'image/svg+xml')
  if (xml.documentElement.localName !== 'svg') return null
  let sequence = 0
  function visit(element, root = false) {
    const attributes = Object.fromEntries([...element.attributes].filter(a => !/^on|href$/i.test(a.name)).map(a => [a.name, a.value]))
    const tag = element.localName
    const layer = { id: root ? id : attributes['data-node-id'] || 'svg-' + (++sequence),
      name: attributes.id || tag, type: root ? 'FRAME' : tag === 'text' ? 'TEXT' : 'SVG_' + tag.toUpperCase(),
      attributes, children: [...element.children].filter(child => !['script','foreignObject'].includes(child.localName)).map(child => visit(child)) }
    for (const key of ['x','y','width','height','opacity']) if (attributes[key] && Number.isFinite(Number(attributes[key]))) layer[key] = Number(attributes[key])
    if (attributes.fill) layer.fills = [{ type:'SVG', value:attributes.fill }]
    if (attributes.stroke) layer.strokes = [{ type:'SVG', value:attributes.stroke }]
    if (tag === 'text') Object.assign(layer, { characters: element.textContent, fontFamily: attributes['font-family'],
      fontWeight: attributes['font-weight'], fontSize: attributes['font-size'] })
    return layer
  }
  return visit(xml.documentElement, true)
}

// Google 授权不能在受控的内嵌页继续。根据实际命中控件判断，不依赖坐标或转发授权链接。
function isGoogleSignIn(point) {
  const node = point ? document.elementFromPoint(point.x * innerWidth, point.y * innerHeight) : document.activeElement
  const button = node?.closest('button,a[href],[role=button]')
  return Boolean(button && /google/i.test([button.innerText, button.getAttribute('aria-label'), button.title].join(' ')))
}

const filesUrl = 'https://www.figma.com/files'

export function webSession(storage, browser = engine(storage)) {
  // 客户端用版本区分登录周期。重启主机后也不能命中上次登录留下的画面。
  let login, timer, verifiedUntil = 0, checking, revision = randomUUID()
  function clearVerification() {
    revision = randomUUID()
    verifiedUntil = 0
    checking = undefined
  }
  // 只在用户曾明确连接且未断开时，允许后台检查该独立会话。记录本身不能证明登录。
  const canResume = () => storage?.get('resumeSession') === true
  function ready() {
    return verifiedUntil > Date.now()
  }
  async function closeLogin() {
    clearTimeout(timer)
    const previous = login
    login = undefined
    await previous?.page?.close()
  }
  // 专用登录页只接受本次交互，不能指定网址、读取选区或下载。关闭后废弃旧令牌。
  async function signIn(input, signal) {
    if (input?.type === 'start') {
      await closeLogin()
      // 已登录时直达项目页，未登录时由站点跳转到登录表单。直接访问 /login 会再次显示表单。
      const manual = browser.pendingLogin?.()
      const page = manual ? undefined : await browser.page(filesUrl, signal, true)
      if (signal.aborted) {
        await page?.close()
        signal.throwIfAborted()
      }
      login = { page, manual, token: randomUUID() }
      timer = setTimeout(() => { void closeLogin() }, 10 * 60_000).unref()
    } else if (!login || input?.token !== login.token) throw new CaptureError('STALE')
    if (input.type === 'close') {
      await closeLogin()
      return { closed: true }
    }
    const current = login
    const { token } = current
    try {
      if (input.type === 'confirmGoogle') {
        if (!current.prompt || input.confirmation !== current.prompt || current.until < Date.now()) throw new CaptureError('STALE')
        if (views.size || checking) throw new CaptureError('BUSY')
        current.prompt = undefined
        await current.page.close()
        current.page = undefined
        current.manual = await browser.manualLogin(signal)
        return { token, manual:true }
      }
      if (current.manual) {
        if (!['start','refresh','finishGoogle'].includes(input.type)) throw new CaptureError('STALE')
        if (!current.manual.closed && input.type === 'finishGoogle' && !current.returning) {
          current.returning = await current.manual.finish(signal) ? Date.now() : 0
          current.manualHelp = !current.returning
        }
        if (current.returning && Date.now() - current.returning > 8000) {
          current.returning = 0
          current.manualHelp = true
        }
        if (!current.manual.closed) return { token, manual:true, returning:Boolean(current.returning), manualHelp:current.manualHelp }

        // 在手动进程退出后复用站点本身的会话。只有文件页可见才算登录成功。
        current.page = await browser.page(filesUrl, signal, true)
        current.manual = undefined
      }
      if (input.type === 'cancelGoogle') current.prompt = undefined
      else if (current.prompt) return { token, confirmation:current.prompt }
      const page = current.page
      if (!page) throw new CaptureError('STALE')
      if (!['start', 'refresh', 'cancelGoogle', 'finishGoogle'].includes(input.type)) {
        if (!['click', 'key', 'wheel', 'paste'].includes(input.type)) throw new CaptureError('PAGE')
        const before = await inspect(page)
        if (!before.workspace) {
          const click = input.type === 'click'
          const activate = input.type === 'key' && ['Enter', ' '].includes(input.key)
          if ((click || activate) && await page.evaluate(isGoogleSignIn,
            click ? { x:bounded(input.x), y:bounded(input.y) } : null) === true) {
            current.prompt = randomUUID()
            current.until = Date.now() + 120000
            return { token, confirmation:current.prompt }
          }
          await interact(page, input, before)
        }
        await pause(input.type === 'key' || input.type === 'paste' ? 12 : 65, undefined, { signal })
      }
      const info = await inspect(page, 'login')
      signal.throwIfAborted()
      if (login !== current) throw new CaptureError('STALE')
      if (info.workspace) return { token, authenticated: true }
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 })
      return { token, image:data, controls:info.controls, urls:[], loggedOut:true }
    } catch (error) {
      if (login === current && (input.type === 'start' || signal.aborted)) await closeLogin()
      throw error
    }
  }

  // 连接只在服务端再次确认受保护的工作区后建立，普通请求不能自行激活连接。
  async function verify(signal, connect = false) {
    if (!connect && ready()) return
    if (checking) {
      await checking
      if (!connect || !login) return
    }
    const current = connect ? login : undefined
    if (current && (!current.page || current.manual || current.prompt)) throw new CaptureError('AUTH')
    if (!current && !verifiedUntil && !canResume()) throw new CaptureError('AUTH')
    const expected = revision
    const task = (async () => {
      const page = current?.page ?? await browser.page(filesUrl, signal)
      try {
        // 冷启动时文件列表常晚于登录状态出现。加载慢不能清除仍然可用的站点会话。
        for (let i = 0; i < 60; i++) {
          const info = await inspect(page)
          signal.throwIfAborted()
          if (revision !== expected || (current && current !== login)) throw new CaptureError('STALE')
          if (info.workspace) {
            if (current) await closeLogin()
            signal.throwIfAborted()
            if (revision !== expected) throw new CaptureError('STALE')
            if (current) {
              revision = randomUUID()
              void releaseAll()
            }
            storage?.set('resumeSession', true)
            verifiedUntil = Date.now() + 60_000
            return
          }
          if (info.loggedOut || current) throw new CaptureError('AUTH')
          await pause(300, undefined, { signal })
        }
        throw new CaptureError('TIMEOUT')
      } finally {
        if (!current) await page.close()
      }
    })()
    checking = task
    try { await task } finally { if (checking === task) checking = undefined }
  }

  // 优先沿用项目列表已打开的设计。隐藏标签只发出打开事件时，在另一个隐藏页加载一次。
  async function openProject(page, signal) {
    if (!page.instance) return
    const project = page.takeProject?.()
    const { targetInfos } = await page.instance.call('Target.getTargets')
    for (const target of targetInfos) {
      if (target.type !== 'page' || target.openerId !== page.targetId || !target.url || target.url === 'about:blank') continue
      try { design(target.url) } catch {
        await page.instance.call('Target.closeTarget', { targetId:target.targetId }).catch(() => {})
        continue
      }
      return browser.attachProject(page, target, signal)
    }
    if (project) return browser.page(design(project).url, signal, true)
  }

  // 新页能显示后再替换旧页。被拒绝的请求不得占用当前会话，也不能被定时刷新重复提交。
  async function frame(page, token, signal, moving, resolving) {
    let info = await inspect(page)
    if (info.loggedOut) throw new CaptureError('AUTH')
    if (resolving && info.ready && info.expected > info.ids.length) {
      const ids = await page.evaluate(collectSelection, { url:info.url, expected:info.expected, ids:info.ids })
      signal.throwIfAborted()
      const current = await inspect(page)
      if (current.loggedOut) throw new CaptureError('AUTH')
      if (current.url !== info.url || current.pageId !== info.pageId || current.expected !== info.expected ||
          ids.length !== current.expected || !current.ids.every(id => ids.includes(id))) throw new CaptureError('INCOMPLETE')
      info = { ...current, ids }
    }
    const files = /^\/files(?:\/|$)/.test(new URL(info.url).pathname)
    const incomplete = info.expected != null && info.ids.length !== info.expected
    const source = /^https:\/\/(?:www\.)?figma\.com\/(?:design|file)\//.test(info.url) ? design(info.url).url : undefined
    const urls = info.ready && !incomplete && source ? info.ids.map(id => nodeUrl(source, id, info.pageId)) : []
    // 合成帧暂不可用时仍可操作。手势结束后的刷新和导出始终使用原画质。
    const image = (moving && page.takeMotion?.()) ||
      (await page.send('Page.captureScreenshot', { format:'jpeg', quality:moving ? 65 : 85 })).data
    signal.throwIfAborted()
    return { image, token, source, urls, incomplete, expected:info.expected, menu: info.menu, files, title: info.title,
      ready: info.workspace || info.ready, loggedOut: info.loggedOut }
  }

  // 账号登录态可以共用，网页、选区和闲置计时按每个面板单独管理。
  const views = new Map()
  async function release(token) {
    const previous = views.get(token)
    if (!previous) return
    views.delete(token)
    clearTimeout(previous.expiry)
    await previous.page.close()
  }
  async function releaseAll() {
    await Promise.all([...views.keys()].map(release))
  }
  return {
    signIn, verify, canResume,
    get revision() { return revision },
    invalidate() {
      storage?.delete('resumeSession')
      clearVerification()
      void releaseAll()
    },
    // 记录上一次已验证的登录，时效由 verify 在打开工作区和每次调用前检查。
    connected: () => verifiedUntil > 0,
    async close() {
      clearVerification()
      await closeLogin()
      await releaseAll()
      await browser.close()
    },
    async canvas(input, signal) {
      const opening = input.type === 'open' || input.type === 'home'
      const resuming = input.type === 'refresh' && input.resume === true
      const token = opening ? randomUUID() : input.token
      let current = views.get(token)
      // 快速切回时，旧面板的最后一帧可能尚未结束。仅恢复请求等待，重新取页以免操作已关闭的标签。
      while (resuming && current?.busy) {
        await current.busy
        signal.throwIfAborted()
        current = views.get(token)
      }
      if (!opening && !current) throw new CaptureError('STALE')
      if (input.type === 'close') { await release(token); return { closed: true } }
      if (current?.busy) throw new CaptureError('BUSY')
      const pending = current && Promise.withResolvers()
      if (current) current.busy = pending.promise
      const moving = input.type === 'wheel' || (input.type === 'drag' && ['start','move'].includes(input.phase))
      const expected = revision
      let next
      try {
        if (opening) {
          const url = input.type === 'home' ? filesUrl : design(input.url).url
          next = await browser.page(url, signal, true)
        } else {
          const { page } = current
          if (!moving) page.stopMotion?.()
          // 切页可能中断拖动的收尾事件，恢复时释放按键，普通轮询保留进行中的手势。
          if (resuming) await releaseDrag(current)
          if (input.type !== 'refresh' && input.type !== 'selection') {
            const before = await inspect(page, input.type === 'wheel' ? 'wheel' : 'full')
            if (before.loggedOut) throw new CaptureError('AUTH')
            if (before.ready && !before.readonly && input.type === 'key' && input.key === 'Delete') throw new CaptureError('DRAG')
            // 由网站处理单击选中、双击打开。首击已经跳转时，不把第二击投到新画布。
            if (input.type !== 'click' || !input.double || before.workspace) {
              if (moving) await page.startMotion?.()
              if (input.type === 'drag') await dragSelection(current, input, before)
              else {
                if (current.drag) await releaseDrag(current)
                await interact(page, input, before)
              }
              if (!moving) await pause(input.type === 'key' || input.type === 'drag' ? 30 : 210, undefined, { signal })
            }
          }
          if (current.files && !moving) next = await openProject(page, signal)
        }
        const page = next ?? current.page
        const result = await frame(page, token, signal, moving, input.type === 'selection')
        if (revision !== expected || views.get(token) !== current) throw new CaptureError('STALE')
        clearTimeout(current?.expiry)
        const expiry = setTimeout(() => { void release(token) }, 15 * 60 * 1000).unref()
        views.set(token, { page, files:result.files, expiry, drag:next ? undefined : current.drag })
        if (next) await current?.page.close()
        return result
      } catch (error) {
        if (current?.drag) await releaseDrag(current).catch(() => {})
        if (next) await next.close()
        else if (views.get(token) === current && current?.files && !opening && ['BLOCKED','GATEWAY_BLOCKED','ACCESS','RATE'].includes(error.code)) {
          // 少数入口会在列表原页内跳转。出错后只恢复文件列表，绝不自动重试被拒绝的设计。
          await current.page.send('Page.navigate', { url: filesUrl }).catch(() => {})
        }
        throw error
      } finally {
        if (current) {
          current.busy = undefined
          pending.resolve()
        }
      }
    },
    async capture(target, signal, formats = exportFormats()) {
      const page = await browser.page(target.url, signal)
      const directory = await mkdtemp(join(tmpdir(), 'flowx-export-'))
      const stop = () => { void page.close() }
      signal.addEventListener('abort', stop, { once: true })
      try {
        let info
        for (let i = 0; i < 65; i++) {
          await pause(500, undefined, { signal })
          info = await inspect(page)
          if (info.loggedOut) throw new CaptureError('AUTH')
          if (info.pageIds?.includes(target.nodeId) && design(info.url).fileKey === target.fileKey) {
            throw new CaptureError('PAGE_LINK')
          }
          if (info.ready && info.ids.length === 1 && info.ids[0] === target.nodeId &&
              (info.expected == null || info.expected === 1) && design(info.url).nodeId === target.nodeId) break
        }
        const verify = state => {
          if (state.loggedOut) throw new CaptureError('AUTH')
          const opened = selection(state.url)
          if (opened.fileKey !== target.fileKey || opened.version !== target.version ||
              opened.nodeId !== target.nodeId || (state.expected != null && state.expected !== 1) ||
              state.ids.length !== 1 || state.ids[0] !== target.nodeId) throw new CaptureError('NODE')
        }
        verify(info)
        if (!info.readonly) throw new CaptureError('BRIDGE')
        let added = false
        for (let i = 0; i < 10; i++) {
          const status = await page.evaluate(control, { action:'setup', added })
          if (status === 'ready') break
          if (status === 'added') added = true
          if (i === 9) throw new CaptureError('EXPORT')
          await pause(400, undefined, { signal })
        }
        const details = await page.evaluate(control, { action:'details' })
        await page.instance.call('Browser.setDownloadBehavior', { behavior:'allowAndName', downloadPath:directory, eventsEnabled:true })
        const preview = formats.includes('png') ? await download(page, directory, 'png', signal) : null
        const frame = formats.some(key => key !== 'png') ? await download(page, directory, 'svg', signal) : null
        verify(await inspect(page))
        if (!frame && (!preview || formats.includes('json'))) throw new CaptureError('EXPORT')
        const document = frame && formats.includes('json')
          ? await page.evaluate(vectorTree, { svg:frame, id:target.nodeId })
          : { id:target.nodeId, name:info.title || 'Figma 选区', type:'FRAME' }
        if (!document) throw new CaptureError('EXPORT')
        if (details) Object.assign(document, details)
        return { document, preview, frame, icons: [], assets: [],
          warnings:['网页导出保留 SVG 可见结构。转曲文字、隐藏图层、组件和变量需要连接配套插件读取。'] }
      } finally {
        signal.removeEventListener('abort', stop)
        if (!page.instance.closed) await page.instance.call('Browser.setDownloadBehavior', { behavior:'deny' }).catch(() => {})
        await page.close()
        await rm(directory, { recursive:true, force:true })
      }
    },
  }
}
