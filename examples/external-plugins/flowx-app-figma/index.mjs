import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { CaptureError, selection, exportFormats } from './client.modules/design.js'
import { readSnapshot, verifyDirectory } from './snapshot.mjs'
import { messages } from './client.modules/messages.js'
import { requirements } from './requirements.mjs'
import { createBridge } from './bridge.mjs'
import { webSession } from './web.mjs'
import { chooseChrome } from './chrome.mjs'
import { collect, createBatches } from './batches.mjs'
import { compareDesign, inspection, renderMedia } from './inspect.mjs'

export { collect }
export const inject = ['apps', 'server']
const root = join(homedir(), 'Downloads', 'Figma Captures', 'Flowx')
const execute = promisify(execFile)
const routes = ['session','login','canvas','pair','requirements','inspect','thumbnail','media','batch','compare','folder']

export function apply(ctx) {
  const bridge = createBridge()
  const web = webSession(ctx.storage)
  let session = new AbortController(), revision = randomUUID(), signingIn = false, viewing = 0
  let inspecting = false
  const batches = createBatches({ root,storage:ctx.storage,bridge,web:{
    capture:(target,signal,formats)=>online(signal,()=>web.capture(target,signal,formats)),
  } })
  // Apps 只管理本机工作区。网页与编辑器各自验证，站点会话过期不影响本机历史和配对。
  function reset(disposed) {
    session.abort()
    batches.stop(disposed)
    bridge.stop()
    session = new AbortController()
    revision = randomUUID()
    if (!disposed) {
      ctx.storage.delete('workspaceEnabled')
      web.invalidate()
    }
    void web.close()
  }
  const connector = {
    id:'figma',name:'Figma',category:'设计',view:'figma',
    description:'连接本机设计工作区，跟随编辑器选区或从需求批量导出。浏览网页时单独登录。',
    icon:new URL('./icon.svg',import.meta.url),
    localReady:()=>ctx.storage?.get('workspaceEnabled')===true,
    async local(){ ctx.storage.set('workspaceEnabled',true) },
    onReset:()=>reset(false),
  }
  ctx.apps.register(connector)
  ctx.effect(()=>()=>reset(true))

  async function online(signal, work) {
    try {
      await web.verify(signal)
      signal.throwIfAborted()
      return await work()
    } catch (error) {
      if (error?.code==='AUTH' && !signal.aborted && (web.connected()||web.canResume())) web.invalidate()
      throw error
    }
  }

  function fromHistory(ref) {
    const item = batches.read(ref?.id).rows.find(row=>row.position===ref?.position)?.item
    if (!item) throw new CaptureError('MISSING')
    return item
  }
  async function historical(input, signal) {
    const item=fromHistory(input.ref)
    if (input.kind==='image') {
      const file = item.exports.preview ?? item.exports.frame
      return { image:await readSnapshot(root,item,file,signal),format:item.preview?'png':'svg' }
    }
    if (input.kind==='media') {
      const group=input.format==='svg'?'icons':'assets'
      const file=item.exports[group].find(row=>row.nodeId===input.nodeId)?.file
      return { image:await readSnapshot(root,item,file,signal),format:group==='icons'?'svg':'png' }
    }
    if (!item.resourcesPath) throw new CaptureError('MISSING')
    const data=await readSnapshot(root,item,'resources.json',signal)
    return { ...data,mode:item.mode,parts:['icons','assets'].flatMap(group=>item.exports[group].map(part=>({
      ...part,format:group==='icons'?'svg':'png',
    }))) }
  }

  // 网页下载与回环请求都独占导出通道。正在导出时可查看历史、浏览及获取轻量的选区事件。
  async function inspect(action,input,signal) {
    if (input.ref) return historical(input,signal)
    if (batches.current() || inspecting || signingIn) throw new CaptureError('BUSY')
    const target=selection(input.url)
    inspecting=true
    try {
      if (action==='thumbnail') {
        if (bridge.connected(target)) {
          const result=await bridge.run(target,'preview',signal)
          if (result?.nodeId!==target.nodeId || !result.image) throw new CaptureError('NODE')
          return { ...result,format:'png',mode:'plugin' }
        }
        const data=await online(signal,()=>web.capture(target,signal,['png']))
        if (!data.preview) throw new CaptureError('MISSING')
        return { image:data.preview,format:'png',mode:'web',name:data.document.name,
          width:data.document.width,height:data.document.height }
      }
      if (action==='media') {
        if (!bridge.connected(target)) throw new CaptureError('BRIDGE')
        const parts=input.parts
        if (!Array.isArray(parts) || !parts.length || parts.length>12 ||
          parts.some(part=>!['svg','png'].includes(part?.format)||typeof part.nodeId!=='string')) throw new CaptureError('FORMAT')
        return { images:Object.fromEntries(await renderMedia(bridge,target,parts,signal)) }
      }
      const { data,source }=await collect(target,bridge,{capture:(value,abort,formats)=>
        online(abort,()=>web.capture(value,abort,formats))},signal,['json','png'])
      return { ...inspection(data,source.mode),image:data.preview }
    } finally { inspecting=false }
  }

  async function perform(action, input = {}, parent, workflow=false) {
    const current=session.signal
    const signal=AbortSignal.any([current,parent])
    signal.throwIfAborted()
    await ctx.apps.checkLocal(connector,async()=>{
      if (!connector.localReady()) throw new CaptureError('LOCAL_DISCONNECTED')
    },signal)
    signal.throwIfAborted()
    if (action==='session') return { revision, webRevision:web.revision,web:web.connected(),resume:web.canResume(),
      files:bridge.list(),active:batches.current() }
    if (action==='login') {
      if (signingIn || batches.current() || inspecting || (input.type==='confirmGoogle' && viewing)) throw new CaptureError('BUSY')
      signingIn=true
      try {
        // 选择完成后直接重新登录，避免页面接触本机路径或复用旧登录令牌。
        const choosing=input.type==='chooseChrome'
        if (choosing) await chooseChrome(ctx.storage,signal)
        const result=await web.signIn(choosing?{type:'start'}:input,signal)
        if (result.authenticated) {
          await web.verify(signal,true)
          return {...result,webRevision:web.revision}
        }
        return result
      } catch (error) {
        if (['BLOCKED','GATEWAY_BLOCKED'].includes(error?.code)) throw new CaptureError('LOGIN_BLOCKED')
        throw error
      } finally { signingIn=false }
    }
    if (action==='pair') return bridge.pair(input.url)
    if (action==='requirements') return requirements(input,signal)
    if (action==='canvas') {
      viewing++
      try { return await online(signal,()=>web.canvas(input,signal)) }
      finally { viewing-- }
    }
    if (action==='compare') {
      const load=ref=>readSnapshot(root,fromHistory(ref),'frame.json',signal)
      return { changes:compareDesign(await load(input.before),await load(input.after)) }
    }
    if (action==='folder') {
      const batch=batches.read(input.id)
      const directory=input.position ? fromHistory(input).directory : dirname(batch.path)
      try {
        if (dirname(directory)!==root && dirname(dirname(directory))!==root) throw new CaptureError('MISSING')
        for (const path of new Set([root,dirname(batch.path),dirname(directory),directory])) await verifyDirectory(path)
        await execute('/usr/bin/open',[directory],{ signal,timeout:5000 })
        return { opened:true }
      } catch { throw new CaptureError('MISSING') }
    }
    if (action!=='batch') return inspect(action,input,signal)
    if (input.type==='list') return { batches:batches.list() }
    if (input.type==='versions') return { versions:batches.versions(input.ref) }
    if (input.type==='detail') return { batch:batches.read(input.id) }
    if (input.type==='cancel') { batches.cancel(input.id);return { stopped:true } }
    if (input.type!=='start') throw new CaptureError('FORMAT')
    if (inspecting || signingIn) throw new CaptureError('BUSY')
    const job=batches.start(input,workflow?signal:current)
    if (!workflow) {
      job.done.catch(()=>{})
      return { id:job.batch.id }
    }
    const batch=await job.done
    signal.throwIfAborted()
    if (batch.status==='failed'||batch.status==='cancelled') throw new CaptureError(batch.error??batch.rows[0].code??'FAILED')
    return batch
  }

  ctx.provide('figma',{
    async exportSelection(input,signal) {
      const result=await perform('batch',{ type:'start',rows:[{ url:input.url }],formats:exportFormats() },signal,true)
      return { ...result.rows[0].item,batchPath:result.path,batchId:result.id }
    },
    async exportBatch(input,signal) { return perform('batch',{...input,type:'start'},signal,true) },
    async requirements(input,signal) { return perform('requirements',input,signal) },
  })
  for (const action of routes) {
    ctx.server.route('POST','/api/apps/figma/'+action,async req=>{
      ctx.apps.checkRequest(req)
      try {
        if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.response.socket?.remoteAddress)) throw new CaptureError('ACCESS')
        req.response.setHeader('cache-control','no-store')
        return await perform(action,req.body,req.signal)
      } catch (error) {
        const code=req.signal.aborted?'SUPERSEDED':Object.hasOwn(messages,error?.code)?error.code:'FAILED'
        if (!req.response.destroyed) {
          req.response.writeHead(code==='BUSY'?409:code==='AUTH'?401:422,{'content-type':'application/json'})
          const source=action==='canvas' && code==='GATEWAY_BLOCKED' && error instanceof CaptureError ? error.source:undefined
          req.response.end(JSON.stringify({ error:{code,source} }))
        }
      }
    })
  }
}
