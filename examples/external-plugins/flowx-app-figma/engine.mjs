import { execFile, spawn } from 'node:child_process'
import { mkdtemp, stat } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { CaptureError, design } from './client.modules/design.js'
import { findChrome } from './chrome.mjs'

export const screen = { width: 1440, height: 920 }

const execute = promisify(execFile)

// 仅按本次启动的子进程身份正常退出。拒绝来自页面的 PID，不对同名浏览器发全局退出命令。
async function finishManual(child, directory, signal) {
  if (process.platform !== 'darwin' || child.exitCode !== null || child.signalCode !== null) return false
  const pid = String(child.pid)
  try {
    const options = { timeout:3500, signal }
    const { stdout } = await execute('/bin/ps', ['-ww', '-p', pid, '-o', 'ppid=,command='], options)
    const command = stdout.trim()
    if (!command.startsWith(process.pid + ' ' + child.spawnfile + ' --user-data-dir=' + directory + ' ') ||
        !command.includes(' --app=https://www.figma.com/login')) return
    if (child.exitCode !== null || child.signalCode !== null) return
    const script = `ObjC.import('AppKit')
      function run(args) {
        const pid = Number(args[0])
        const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
        if (app.processIdentifier === pid && ObjC.unwrap(app.bundleIdentifier) === 'com.google.Chrome' &&
            !app.terminated) return app.terminate
        return false
      }`
    const reply = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, pid], options)
    return reply.stdout.trim() === 'true'
  } catch {
    signal.throwIfAborted()
    return false
  }
}

// 仅由隔离浏览器维护站点登录。Flowx 记录专用目录的位置，绝不复用用户正在工作的配置。
async function profile(storage) {
  const saved = storage.get('engineProfile')
  if (typeof saved === 'string' && dirname(saved) === tmpdir() && /^flowx-design-[\w-]+$/.test(basename(saved))) {
    const info = await stat(saved).catch(() => null)
    if (info?.isDirectory() && (process.platform === 'win32' || info.uid === process.getuid())) return saved
  }
  const directory = await mkdtemp(join(tmpdir(), 'flowx-design-'))
  storage.set('engineProfile', directory)
  return directory
}

// 交互、登录验证和导出都只用隐藏标签。不支持此模式时停止，不尝试打开窗口。
function hiddenPage(call) {
  return call('Target.createTarget', { url:'about:blank', background:true, hidden:true, focus:false })
}

// Chrome 在冷启动时可能没有可用的后台目标。这时临时加载随插件提供的无权限工作线程，
// 建立空白隐藏页后立即卸载。保留空白页直到进程关闭，让之后的请求无需再次初始化。
async function preparePages(call) {
  try {
    await hiddenPage(call)
    return
  } catch (error) {
    if (error.code !== 'ENGINE') throw error
  }
  const { id } = await call('Extensions.loadUnpacked', { path:join(import.meta.dirname, 'startup') })
  try {
    for (let attempt = 0; attempt < 20; attempt++) {
      const { targetInfos } = await call('Target.getTargets')
      if (targetInfos.length) break
      await pause(100)
    }
    await hiddenPage(call)
  } finally {
    await call('Extensions.uninstall', { id })
  }
}

// 专用 Chrome 只在本机匿名管道中通信，不开放调试端口，也不操作其他浏览器窗口。
async function launch(storage) {
  const chrome = await findChrome(storage)
  const directory = await profile(storage)
  const child = spawn(chrome, [
    '--no-startup-window', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-notifications', '--disable-background-networking',
    '--user-data-dir=' + directory,
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true })
  const inflight = new Map()
  const events = new Set()
  const exited = new Promise(resolve => child.once('close', resolve))
  let closed = false, seq = 0, pending = ''
  function finish() {
    closed = true
    for (const job of inflight.values()) job.fail()
    inflight.clear()
    events.clear()
  }
  child.once('error', finish)
  child.once('exit', finish)
  const writer = child.stdio[3], reader = child.stdio[4]
  writer.on('error', finish)
  reader.on('error', finish)
  reader.setEncoding('utf8')
  reader.on('data', chunk => {
    const frames = (pending + chunk).split('\0')
    pending = frames.pop()
    if (pending.length > 128 * 1024 * 1024) { child.kill(); finish(); return }
    for (const frame of frames) {
      if (!frame) continue
      let message
      try { message = JSON.parse(frame) } catch { continue }
      if (!message.id) {
        for (const fn of events) fn(message)
        continue
      }
      const job = inflight.get(message.id)
      if (message.error) job?.fail()
      else job?.done(message.result)
    }
  })
  function call(method, params = {}, sessionId) {
    if (closed) throw new CaptureError('ENGINE')
    const id = ++seq
    return new Promise((resolve, reject) => {
      function end() { clearTimeout(timer); inflight.delete(id) }
      const timer = setTimeout(() => { end(); reject(new CaptureError('TIMEOUT')) }, 30000)
      inflight.set(id, {
        done(value) { end(); resolve(value) },
        fail() { end(); reject(new CaptureError('ENGINE')) },
      })
      writer.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }
  async function close() {
    if (!closed) await call('Browser.close').catch(() => child.kill())
    // 必须等进程退出、释放专用目录后，才允许切换到手动登录。
    await exited
  }
  try {
    await call('Browser.getVersion')
    await call('Browser.setDownloadBehavior', { behavior: 'deny' })
    await preparePages(call)
  } catch (error) {
    await close()
    throw error
  }
  return { call, close, events, get closed() { return closed } }
}

export function engine(storage) {
  let ready, manual
  async function close() {
    const previous = ready
    ready = undefined
    await previous?.then(instance => instance.close()).catch(() => {})
  }
  // 只在用户确认后启动。独立进程只接收固定的 Figma 登录地址，无调试管道，无输入转发。
  // 不附着用户现有的 Chrome，仅在用户确认返回时退出本次窗口，也不读取账号或凭据。
  async function manualLogin(signal) {
    if (manual) throw new CaptureError('MANUAL_BUSY')
    const run = { closed:false }
    manual = run
    try {
      await close()
      const chrome = await findChrome(storage)
      const directory = await profile(storage)
      signal.throwIfAborted()
      await new Promise((resolve, reject) => {
        const child = spawn(chrome, [
          '--user-data-dir=' + directory, '--no-first-run', '--no-default-browser-check', '--disable-sync',
          '--disable-background-mode', '--app=https://www.figma.com/login',
        ], { stdio:'ignore' })
        run.finish = async request => {
          if (manual !== run || run.closed) return false
          return await finishManual(child, directory, request)
        }
        child.once('error', () => reject(new CaptureError('ENGINE')))
        child.once('spawn', resolve)
        child.once('close', () => {
          run.closed = true
          if (manual === run) manual = undefined
        })
        child.unref()
      })
      return run
    } catch (error) {
      if (manual === run) manual = undefined
      throw error
    }
  }
  async function browser() {
    if (manual) throw new CaptureError('MANUAL_BUSY')
    if (!ready || (await ready)?.closed) {
      ready = launch(storage).catch(error => { ready = undefined; throw error })
    }
    return await ready
  }
  // 新建页需要导航，站点自己打开的项目页只附着一次，保留原请求与站内跳转。
  async function attach(instance, targetId, signal, url) {
    let project, observe, streaming = false, latest, idle
    const close = async () => {
      clearTimeout(idle)
      latest = undefined
      instance.events.delete(observe)
      if (!instance.closed) await instance.call('Target.closeTarget', { targetId }).catch(() => {})
    }
    try {
      const { sessionId } = await instance.call('Target.attachToTarget', { targetId, flatten: true })
      const send = (method, params) => instance.call(method, params, sessionId)
      const evaluate = async (fn, argument) => {
        const result = await send('Runtime.evaluate', { expression: '(' + fn.toString() + ')(' +
          JSON.stringify(argument ?? null) + ')', returnByValue: true, awaitPromise: true })
        if (result.exceptionDetails) throw new CaptureError('PAGE')
        return result.result?.value
      }
      // Chrome 会按宿主屏幕倍率与模拟倍率的比值换算滚轮位移。先记录真实倍率，避免高分屏拖动过头。
      const scale = await evaluate(() => window.devicePixelRatio)
      const wheelScale = Number.isFinite(scale) && scale >= 0.5 && scale <= 8 ? scale : 1
      await send('Emulation.setDeviceMetricsOverride', { ...screen, deviceScaleFactor: 1, mobile: false })
      // 只在连续手势期间接收本页的合成帧。立即确认并覆盖旧帧，不为慢客户端积压图片。
      function stopMotion() {
        clearTimeout(idle)
        latest = undefined
        if (!streaming) return
        streaming = false
        if (!instance.closed) send('Page.stopScreencast').catch(() => {})
      }
      async function startMotion() {
        clearTimeout(idle)
        if (!streaming) {
          streaming = true
          try {
            await send('Page.startScreencast', { format:'jpeg', quality:65, maxWidth:screen.width, maxHeight:screen.height })
          } catch { streaming = false }
        }
        if (streaming) idle = setTimeout(stopMotion, 320).unref()
      }
      function takeMotion() {
        const image = latest
        latest = undefined
        return image
      }
      // 隐藏标签没有原生弹窗。只接收本页由用户触发的设计链接，不保留分享参数。
      observe = event => {
        if (event.sessionId !== sessionId) return
        if (event.method === 'Page.frameNavigated' && !event.params.frame.parentId) stopMotion()
        if (event.method === 'Page.screencastFrame' && streaming && !instance.closed) {
          latest = event.params.data
          send('Page.screencastFrameAck', { sessionId:event.params.sessionId }).catch(() => {})
        }
        if (event.method !== 'Page.windowOpen' || !event.params?.userGesture) return
        try { project = design(event.params.url).url } catch { /* 忽略授权页和外部链接。 */ }
      }
      instance.events.add(observe)
      await send('Page.enable')
      // 仅给隐藏文档模拟焦点，让输入控件和画布正常刷新。不激活浏览器或系统窗口。
      await send('Emulation.setFocusEmulationEnabled', { enabled:true })
      if (url) {
        const nav = await send('Page.navigate', { url })
        if (nav.errorText) throw new CaptureError('NETWORK')
        await pause(500, undefined, { signal })
      }
      signal.throwIfAborted()
      function takeProject() {
        const url = project
        project = undefined
        return url
      }
      return { instance, send, evaluate, close, targetId, sessionId, takeProject, wheelScale, startMotion, takeMotion, stopMotion }
    } catch (error) {
      await close()
      throw error
    }
  }
  return {
    async attachProject(opener, target, signal) {
      if (target.type !== 'page' || target.openerId !== opener.targetId ||
          target.targetId === opener.targetId) throw new CaptureError('ORIGIN')
      return attach(opener.instance, target.targetId, signal)
    },
    close, manualLogin, pendingLogin: () => manual,
    async page(url, signal) {
      signal.throwIfAborted()
      const instance = await browser()
      signal.throwIfAborted()
      const { targetId } = await hiddenPage(instance.call)
      return attach(instance, targetId, signal, url)
    },
  }
}
