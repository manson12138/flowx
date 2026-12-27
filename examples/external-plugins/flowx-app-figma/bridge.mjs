import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { CaptureError, selection, nodeUrl } from './client.modules/design.js'

const port = 41837
const host = '127.0.0.1'
const nonce = () => randomBytes(24).toString('hex')

// 只有用户发起配对才监听回环地址。一次性配对码绑定具体设计，连接密钥只驻留内存。
export function createBridge() {
  let server, pairing, timer
  const files = new Map()
  function drop(file) {
    if (files.get(file.key) !== file) return
    files.delete(file.key)
    file.job?.reject(new CaptureError('BRIDGE'))
    file.wait?.(null)
  }
  function stop() {
    clearInterval(timer)
    pairing = undefined
    for (const file of files.values()) drop(file)
    server?.close()
    server?.closeAllConnections()
    server = undefined
  }
  async function handle(req, res) {
    const send = (code, data) => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    // Figma 开发清单要求 localhost。只接受固定的回环主机和端口，监听地址仍限 IPv4 回环。
    if (![host + ':' + port, 'localhost:' + port].includes(req.headers.host) || req.url !== '/bridge' ||
        !['null', 'https://www.figma.com', 'https://figma.com'].includes(req.headers.origin)) return send(403, {})
    res.setHeader('access-control-allow-origin', req.headers.origin)
    res.setHeader('access-control-allow-headers', 'content-type')
    res.setHeader('access-control-allow-methods', 'POST')
    res.setHeader('access-control-allow-private-network', 'true')
    if (req.method === 'OPTIONS') return send(204, null)
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return send(403, {})
    const parts = []
    let bytes = 0
    for await (const part of req) {
      bytes += part.length
      if (bytes > 128 * 1024 * 1024) return send(413, {})
      parts.push(part)
    }
    const body = JSON.parse(Buffer.concat(parts).toString())
    if (body.type === 'join') {
      if (!pairing || pairing.until < Date.now() || pairing.code !== body.code) return send(403, {})
      const target = pairing.target
      const { fileKey, nodeId } = target
      if (body.nodeId !== nodeId || (body.fileKey && body.fileKey !== fileKey)) return send(409, {})
      pairing = undefined
      if (files.has(fileKey)) drop(files.get(fileKey))
      const file = { key: fileKey, target, connection:randomUUID(), secret: nonce(), seen: Date.now(), revision:0, nodes:[] }
      files.set(fileKey, file)
      return send(200, { key: fileKey, secret: file.secret })
    }
    const file = files.get(body.key)
    if (!file || file.secret !== body.secret) return send(403, {})
    file.seen = Date.now()
    // 选区通知独立于导出请求。序号防止较早的通知覆盖新的选区。
    if (body.type === 'selection') {
      if (!Number.isSafeInteger(body.revision) || body.revision <= file.revision) return send(200, {})
      if (!Array.isArray(body.nodes) || body.total !== body.nodes.length ||
          body.nodes.some(node=>typeof node?.id!=='string')) return send(400, {})
      const source=new URL(file.target.url)
      source.searchParams.delete('page-id')
      if (typeof body.pageId==='string') source.searchParams.set('page-id',body.pageId)
      const nodes = body.nodes.map(({ id, name, width, height, type }) => ({
        url:nodeUrl(source.href, id), name:String(name || id), width, height, type,
      }))
      Object.assign(file, { revision:body.revision, nodes, name:String(body.name || file.key), page:String(body.page || '') })
      return send(200, {})
    }
    if (body.type === 'poll') {
      // 长轮询在桌面最小化时也无需依赖前台动画帧。
      file.wait?.(null)
      const work = file.job?.task
      if (work) return send(200, work)
      const finish = task => {
        if (file.wait !== finish) return
        clearTimeout(timeout)
        file.wait = undefined
        send(200, task ?? {})
      }
      const timeout = setTimeout(() => finish(null), 12000)
      res.once('close', () => finish(null))
      file.wait = finish
      return
    }
    if (body.type === 'leave') {
      drop(file)
      return send(200, {})
    }
    // 被取消的渲染可以晚于下一项返回。应答旧任务但绝不把它交给新请求。
    if (body.type==='result' && file.cancelled?.delete(body.id)) return send(200,{})
    const job = file.job
    if (body.type !== 'result' || !job || body.id !== job.task.id) return send(409, {})
    if (body.error) job.reject(new CaptureError(['NODE','PAGE_LINK'].includes(body.error) ? body.error : 'BRIDGE'))
    else job.resolve(body.result)
    send(200, {})
  }

  return {
    stop,
    async pair(link) {
      const target = selection(link)
      if (target.version) throw new CaptureError('VERSION')
      if (!server) {
        const listener = createServer((req, res) => {
          handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end() })
        })
        await new Promise((resolve, reject) => {
          listener.once('error', () => reject(new CaptureError('PORT')))
          listener.listen(port, host, resolve)
        })
        server = listener
        timer = setInterval(() => {
          for (const file of files.values()) {
            if (!file.job && Date.now() - file.seen > 35000) drop(file)
          }
          if (!files.size && (!pairing || pairing.until <= Date.now())) stop()
        }, 10000)
      }
      pairing = { code: randomBytes(12).toString('hex'), target, until: Date.now() + 180000 }
      return { code: target.nodeId + '/' + pairing.code }
    },
    list() {
      return [...files.values()].filter(file => this.connected(file.target)).map(file => ({
        key:file.key, connection:file.connection, name:file.name || file.key, page:file.page, revision:file.revision, nodes:file.nodes,
      }))
    },
    connected(target) {
      const file = files.get(target.fileKey)
      return Boolean(!target.version && file && (file.job || Date.now() - file.seen < 30000))
    },
    async run(target, action, signal, formats, parts) {
      signal.throwIfAborted()
      const file = files.get(target.fileKey)
      if (!file || target.version) throw new CaptureError('BRIDGE')
      if (file.job) throw new CaptureError('BUSY')
      const active = AbortSignal.any([signal, AbortSignal.timeout(120000)])
      try {
        return await new Promise((resolve, reject) => {
          const task = { id: nonce(), action, formats, parts, nodeId: target.nodeId ?? null }
          file.job = { task, resolve, reject }
          active.addEventListener('abort', () => {
            if (file.job?.task !== task) return
            file.cancelled ??= new Set()
            file.cancelled.add(task.id)
            reject(new CaptureError('TIMEOUT'))
          }, { once: true })
          file.wait?.(task)
        })
      } finally {
        file.job = undefined
      }
    },
  }
}
