import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CaptureError, exportFormats, identity, partKey, selection } from './client.modules/design.js'
import { messages } from './client.modules/messages.js'
import { candidates, fingerprint, renderMedia } from './inspect.mjs'
import { readSnapshot, saveSnapshot, verifyDirectory } from './snapshot.mjs'

const json = value => JSON.parse(JSON.stringify(value))
const codeOf = e => Object.hasOwn(messages,e?.code) ? e.code : 'FAILED'

// 编辑器读取分两步，先固定目标和结构，随后只渲染需要的资源。
// 已选定编辑器的任务不得在断线后用网页近似信息替换原始图层。
export async function collect(target, bridge, web, signal, formats = exportFormats(), expected) {
  const mode = expected==='web' ? 'web' : bridge.connected(target) ? 'plugin' : 'web'
  if (expected && mode !== expected) throw new CaptureError(expected === 'plugin' ? 'BRIDGE' : 'CHANGED')
  if (mode === 'web' && formats.length === 1 && formats[0] === 'assets') throw new CaptureError('UNAVAILABLE')
  const data = mode === 'plugin' ? await bridge.run(target, 'inspect', signal) : await web.capture(target, signal, formats)
  if (data?.document?.id !== target.nodeId || !Array.isArray(data.icons) || !Array.isArray(data.assets)) {
    throw new CaptureError('NODE')
  }
  const { fileKey, nodeId, url, version } = target
  return { source:{ fileKey,nodeId,url,version,mode,formats,fingerprint:fingerprint(data) }, data }
}

// 只有主机索引中仍可读取、属于相同图层和输出范围的文件可作为增量基线。
async function reuseFiles(root, item, signal) {
  const files = new Map()
  let complete = !item.missing
  // 单个文件损坏只影响该文件，其他通过校验的素材仍可复用。
  async function check(file,key) {
    if (!file) return
    try {
      const value=await readSnapshot(root,item,file,signal)
      if (key) files.set(key,value)
    } catch (error) {
      signal.throwIfAborted()
      if (error.code!=='MISSING') throw error
      complete=false
    }
  }
  for (const key of ['preview','frame']) await check(item.exports[key],key)
  for (const [group,format] of [['icons','svg'],['assets','png']]) {
    for (const part of item.exports[group]) await check(part.file,partKey({...part,format}))
  }
  if (item.framePath) {
    await check('frame.json')
    await check('resources.json')
  }
  return {files,complete}
}

async function publish(root, batch) {
  const dir = join(root,batch.id)
  await mkdir(root,{ recursive:true, mode:0o700 })
  await verifyDirectory(root)
  await mkdir(dir,{ recursive:true, mode:0o700 })
  await verifyDirectory(dir)
  const stage = join(dir,'.'+randomUUID())
  try {
    await writeFile(stage,JSON.stringify(batch,null,2),{ flag:'wx',mode:0o600 })
    await rename(stage,batch.path)
  } finally { await rm(stage,{ force:true }) }
}

// 对完整快照按节点比对，未变化直接引用上次文件。缺件补导形成新快照，不回写旧版本。
async function captureRow(env, batch, row, previous, signal, progress) {
  const { root, bridge, web } = env
  const target = selection(row.url)
  const { formats } = batch
  const base = previous?.item
  let checked
  if (batch.strategy==='retry' && base && !base.missing) {
    checked=await reuseFiles(root,base,signal)
    if (checked.complete) return {item:base,reused:true,mode:base.mode}
  }
  const { source, data } = await collect(target,bridge,web,signal,formats,row.mode)
  const editor = source.mode === 'plugin'
  if (row.fingerprint && row.fingerprint !== source.fingerprint) throw new CaptureError('CHANGED')
  let cached = new Map()
  if (base && batch.strategy !== 'full' && editor && base.mode === source.mode) {
    if (source.fingerprint === base.fingerprint) {
      checked ??= await reuseFiles(root,base,signal)
      if (checked.complete) return {item:base,reused:true}
      cached = checked.files
    } else if (batch.strategy === 'retry') throw new CaptureError('CHANGED')
  }
  if (editor) {
    const available = formats.includes('assets') ? candidates(data.document) : []
    const picks = row.parts && new Set(row.parts)
    const selected = picks ? available.filter(part=>picks.has(partKey(part))) : available
    if (picks && picks.size !== selected.length) throw new CaptureError('CHANGED')
    const need = formats.filter(key => (key === 'png' && !cached.has('preview')) || (key === 'svg' && !cached.has('frame')))
    const images = need.length ? await bridge.run(target,'capture',signal,need) : {}
    data.preview = cached.get('preview') ?? images.preview
    data.frame = cached.get('frame') ?? images.frame
    const missing = selected.filter(part=>!cached.has(partKey(part)))
    const rendered = await renderMedia(bridge,target,missing,signal,progress)
    for (const part of selected) {
      const key = partKey(part)
      const list = part.format === 'svg' ? data.icons : data.assets
      list.push({ ...part, [part.format]:cached.get(key) ?? rendered.get(key) })
    }
    // 大画板分批导出期间可能有人编辑，不能混合不同时间点的样式与切图。
    if (need.length || selected.length) {
      const final = await bridge.run(target,'inspect',signal)
      if (fingerprint(final) !== source.fingerprint) throw new CaptureError('CHANGED')
    }
  }
  signal.throwIfAborted()
  if (!editor) {
    // 网页没有可靠的版本标记。必须先取回请求的文件，再按实际字节判断是否需要保存。
    source.fingerprint = fingerprint({ document:[source.fingerprint,data.preview,data.frame] })
    if (batch.strategy === 'incremental' && base?.mode === 'web' && !base.missing && source.fingerprint === base.fingerprint) {
      if ((await reuseFiles(root,base,signal)).complete) return { item:base, reused:true }
    }
  }
  try {
    return { item:await saveSnapshot(root,{ data,source },signal,{ id:batch.id,position:row.position }) }
  } catch (error) {
    signal.throwIfAborted()
    throw error instanceof CaptureError ? error : new CaptureError('SAVE')
  }
}

export function planRows(rows, bridge) {
  if (!Array.isArray(rows) || !rows.length) throw new CaptureError('LINK')
  const unique = new Map()
  for (const row of rows) {
    const target = selection(row?.url)
    const key = identity(target.url)
    if (unique.has(key)) continue
    const mode = row.parts ? 'plugin' : row.mode ?? (bridge.connected(target) ? 'plugin' : 'web')
    if (!['plugin','web'].includes(mode)) throw new CaptureError('FORMAT')
    if (row.parts && (!Array.isArray(row.parts) || row.parts.some(part=>typeof part !== 'string'))) throw new CaptureError('FORMAT')
    unique.set(key,{ position:unique.size+1,url:target.url,mode,status:'pending',
      parts:row.parts ? [...new Set(row.parts)].sort() : undefined,
      fingerprint:typeof row.fingerprint === 'string' ? row.fingerprint : undefined })
  }
  return [...unique.values()]
}

function summary(batch) {
  const count = status => batch.rows.filter(row=>row.status===status).length
  return { id:batch.id, created:batch.created, status:batch.status, total:batch.rows.length, strategy:batch.strategy,
    done:count('saved'), failed:count('failed'), reused:batch.rows.filter(row=>row.reused).length,
    missing:batch.rows.reduce((sum,row)=>sum+(row.item?.missing??0),0), error:batch.error,
    current:batch.rows.find(row=>row.status==='running')?.position, progress:batch.progress }
}

// 单主机串行执行。请求断开只取消工作流调用，页面任务由显式停止、断开或卸载终止。
// 每完成一项就保存检查点。崩溃后只标记中断，等待用户决定是否再次触发外部导出。
export function createBatches(env) {
  const { storage,root,bridge } = env
  let active
  const list = () => storage.get('batchList') ?? []
  function read(id) {
    if (active && active.batch.id===id) return json(active.batch)
    const batch = typeof id === 'string' && list().some(entry=>entry.id===id) && storage.get('batch/'+id)
    if (!batch) throw new CaptureError('MISSING')
    if (batch.status === 'running') {
      batch.status = 'interrupted'
      batch.error = 'INTERRUPTED'
      for (const row of batch.rows) if (row.status==='running') row.status='pending'
    }
    return batch
  }
  function checkpoint(batch) {
    storage.set('batch/'+batch.id,json(batch))
    const all = [summary(batch),...list().filter(item=>item.id!==batch.id)]
    storage.set('batchList',json(all.slice(0,40)))
    for (const entry of all.slice(40)) storage.delete('batch/'+entry.id)
  }
  async function execute(job, previous, signal) {
    const { batch } = job
    try {
      for (const row of batch.rows) {
        signal.throwIfAborted()
        const prior = previous?.rows[row.position-1]
        row.status='running'
        batch.progress=undefined
        try {
          const result = await captureRow(env,batch,row,prior,signal,(done,total)=>{batch.progress={done,total}})
          signal.throwIfAborted()
          Object.assign(row,result,{ status:'saved' })
        } catch (error) {
          signal.throwIfAborted()
          row.status='failed'
          row.code=codeOf(error)
        }
        checkpoint(batch)
      }
      batch.status=batch.rows.every(row=>row.status==='failed')?'failed':
        batch.rows.some(row=>row.status==='failed'||row.item?.missing)?'partial':'done'
    } catch (error) {
      batch.status=signal.aborted?'cancelled':'failed'
      batch.error=signal.aborted?'CANCELLED':codeOf(error)
      for (const row of batch.rows) if(row.status==='running') row.status='pending'
    }
    delete batch.progress
    try { await publish(root,batch) } catch { batch.error='SAVE';batch.status='failed' }
    if (!job.disposed) checkpoint(batch)
    return batch
  }
  function start(input, parent) {
    if (active) throw new CaptureError('BUSY')
    parent.throwIfAborted()
    const previous = input?.base ? read(input.base) : undefined
    const strategy = previous ? input.strategy : 'full'
    if (!['full','incremental','retry'].includes(strategy)) throw new CaptureError('FORMAT')
    const rows = planRows(previous?.rows ?? input?.rows,bridge)
    const formats = exportFormats(previous?.formats ?? input?.formats)
    if (previous) for (const row of rows) {
      delete row.fingerprint
      if (row.mode==='web'&&bridge.connected(selection(row.url))) row.mode='plugin'
    }
    const id = randomUUID()
    const batch={ id,path:join(root,id,'batch.json'),created:new Date().toISOString(),formats,rows,strategy,
      status:'running',base:previous?.id,skipped:previous?.skipped ?? (Number.isSafeInteger(input.skipped)?input.skipped:0) }
    checkpoint(batch)
    const job=active={ batch,stop:new AbortController() }
    const signal=AbortSignal.any([parent,job.stop.signal])
    job.done=execute(job,previous,signal).finally(()=>{if(active===job)active=undefined})
    return job
  }
  return {
    read, start,
    list:()=>list().map(item=>item.status==='running' ? summary(active?.batch.id===item.id?active.batch:read(item.id)) : item),
    current:()=>active && summary(active.batch),
    versions(ref) {
      const item=read(ref?.id).rows.find(row=>row.position===ref?.position)?.item
      if (!item?.framePath) throw new CaptureError('COMPARE')
      const target=selection(item.url)
      const paths=new Set([item.framePath]), versions=[]
      for (const entry of list()) {
        for (const row of read(entry.id).rows) {
          const other=row.item
          if (!other?.framePath || other.mode!==item.mode || paths.has(other.framePath)) continue
          const candidate=selection(other.url)
          if (candidate.fileKey!==target.fileKey || candidate.nodeId!==target.nodeId) continue
          paths.add(other.framePath)
          versions.push({ id:entry.id,position:row.position,created:other.capturedAt,version:candidate.version })
        }
      }
      return versions
    },
    cancel(id) {
      if (!active || active.batch.id!==id) throw new CaptureError('STALE')
      active.stop.abort()
    },
    stop(disposed=false) {
      if (active) { active.disposed ||= disposed;active.stop.abort() }
    },
  }
}
