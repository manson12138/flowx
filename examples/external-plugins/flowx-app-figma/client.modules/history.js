import { createElement as h, useEffect, useRef, useState } from 'react'
import { action, friendly, picture, promptFor } from './model.js'
import { messages } from './messages.js'
import { selection } from './design.js'
import { dimensions } from './inspector.js'

const date = new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})
const states={running:'导出中',failed:'失败',partial:'部分完成',cancelled:'已停止',interrupted:'中断',done:'完成'}
const strategies={full:'全部导出',retry:'补导',incremental:'增量导出'}
export function progress(job) {
  return [states[job.status],(job.done+job.failed)+' / '+job.total,job.current?'第 '+job.current+' 项':'',
    job.progress?'素材 '+job.progress.done+' / '+job.progress.total:'',
    job.reused?'复用 '+job.reused:'',job.failed?'失败 '+job.failed:'',job.missing?'缺失 '+job.missing:''].filter(Boolean).join(' · ')
}

// 屏幕外的画板不渲染缩略图。网页预览需要实际导出 PNG，只在用户点击后执行。
export function Thumbnail({model,url,source,historyRef,enabled=true,empty=false,markPage}) {
  const [image,show]=useState()
  const [load,allow]=useState(source!=='web'||Boolean(historyRef))
  const [visible,see]=useState(false)
  const [error,report]=useState('')
  const host=useRef()
  useEffect(()=>{
    if (!window.IntersectionObserver) {see(true);return}
    const observer=new IntersectionObserver(entries=>see(entries.some(e=>e.isIntersecting)))
    observer.observe(host.current)
    return ()=>observer.disconnect()
  },[])
  const id=historyRef?.id,position=historyRef?.position
  useEffect(()=>{
    if (!enabled || !visible || !load || empty || image || error) return
    const controller=new AbortController()
    const signal=controller.signal
    const request=id?model.request:model.enqueue
    request('thumbnail',{url,ref:id?{id,position}:undefined,kind:'image'},signal)
      .then(data=>{if(!signal.aborted)show(data)})
      .catch(e=>{
        if (signal.aborted) return
        if (e.code==='PAGE_LINK' && markPage) markPage(url)
        else report(friendly(e))
      })
    return ()=>controller.abort()
  },[url,id,position,enabled,visible,load,empty,image,error])
  return h('div',{className:'fg-preview',ref:host},
    image?h('img',{src:picture(image),alt:image.name||'选区预览'}):empty?'未选整板预览':
    !enabled?'等待导出完成':!load?action('加载网页预览',()=>allow(true),false,'fx-btn-sm'):
    error?h('div',null,h('small',null,error),action('重试',()=>report(''),false,'fx-btn-sm')):'正在加载…',
    image&&!historyRef&&h('small',null,[image.name,dimensions(image)].filter(Boolean).join(' · ')))
}

function VersionPicker({model,reference,compare}) {
  const [versions,set]=useState()
  const [error,report]=useState('')
  async function list(){
    try {set((await model.request('batch',{type:'versions',ref:reference})).versions)}
    catch(e){report(friendly(e))}
  }
  return h('div',{className:'fg-line'},
    action(versions?'收起版本':'对比版本',()=>versions?set(null):list(),false,'fx-btn-sm'),
    error&&h('small',{role:'alert'},error),
    versions?.length===0&&h('small',null,'暂无其他同源图层快照。'),
    versions?.map(row=>h('button',{key:row.id+row.position,className:'fx-btn fx-btn-sm',type:'button',
      onClick:()=>compare(row.created<=reference.created?{before:row,after:reference}:{before:reference,after:row})},
      '与 '+date.format(new Date(row.created))+(row.version?' · '+row.version:'')+' 比较')))
}

function Result({model,batch,row,inspect,compare,copy,perform,browse}) {
  const {item,position}=row
  if (!item) return h('div',{className:'fg-box fg-stack'},h('b',null,'第 '+position+' 项 · '+selection(row.url).nodeId),
    h('div',{className:'fg-warning'},row.code?messages[row.code]:batch.status!=='running'?'尚未导出':
      row.status==='running'?'正在导出':'等待处理'),
    row.code==='PAGE_LINK'&&action('在本页框选',()=>browse(row.url)),
    action('复制链接',()=>copy(row.url)))
  const ref={id:batch.id,position,created:item.capturedAt}
  const limits=item.mode==='web'?'网页 · 未读取独立图标清单':item.formats.includes('assets')?
    '编辑器 · 图标 '+item.icons+'/'+item.iconTotal:'编辑器 · 未选择切图'
  const missing=[...item.exports.icons,...item.exports.assets].filter(part=>!part.file)
  return h('article',{className:'fg-box fg-result'},
    h(Thumbnail,{model,historyRef:ref,empty:!item.preview&&!item.svg}),
    h('div',{className:'fg-stack fg-meta'},
      h('strong',null,position+'. '+item.name+(row.reused?' · 已复用':'')),
      h('small',null,limits+(item.formats.includes('assets')?' · 图片 '+item.images+'/'+item.imageTotal:'')),
      item.framePath&&h('small',null,item.layers+' 层 · '+item.texts+' 处可读文字'),
      item.warnings.map(value=>h('div',{key:value,className:'fg-warning'},value)),
      missing.length>0&&h('details',null,h('summary',null,'查看缺失素材'),missing.map((part,i)=>h('p',{key:i},part.name+' · '+part.nodeId))),
      h('div',{className:'fg-line'},
        item.framePath&&action('检查图层',()=>inspect({url:item.url,ref})),
        action('打开文件夹',()=>perform(()=>model.request('folder',ref))),
        action('复制路径',()=>copy(item.directory)),
        item.resourcesPath&&action('复制 JSON 路径',()=>copy(item.resourcesPath)),
        action('复制链接',()=>copy(row.url))),
      item.framePath&&h(VersionPicker,{model,reference:ref,compare})))
}

function Batch({model,batch,active,web,start,inspect,compare,workflow,login,pair,browse}) {
  const owner=useRef()
  const [notice,announce]=useState('')
  const [error,report]=useState('')
  const [projects,show]=useState([])
  const [project,select]=useState('')
  const [pending,wait]=useState(false)
  const ready=batch.rows.some(row=>row.item)&&batch.error!=='SAVE'&&!['running','interrupted'].includes(batch.status)
  async function perform(fn){
    report('');announce('');wait(true)
    try {await fn()} catch(e) {report(friendly(e))} finally {wait(false)}
  }
  const copy=text=>perform(async()=>announce(await model.copy(owner.current,text)))
  const repeat=strategy=>start({base:batch.id,strategy})
  const retry=batch.rows.some(row=>!row.item||row.item.missing)
  const needsChrome=batch.rows.some(row=>row.code==='CHROME_MISSING')
  const auth=batch.rows.some(row=>row.code==='AUTH')
  const disconnected=batch.rows.find(row=>row.code==='BRIDGE')
  return h('section',{className:'fg-stack',ref:owner},
    h('div',{className:'fg-line fg-spread'},h('h2',null,date.format(new Date(batch.created))+' · '+states[batch.status]),
      h('small',null,'已保存 '+batch.rows.filter(row=>row.item).length+' / '+batch.rows.length+
        (batch.skipped?' · 跳过 '+batch.skipped+' 个链接':''))),
    batch.error&&h('div',{className:'fg-warning'},messages[batch.error]),
    h('div',{className:'fg-line'},
      (needsChrome || (auth&&!web))&&action('登录网页',login,active),
      disconnected&&action('连接编辑器',()=>pair(disconnected.url),active),
      action(retry?'补导失败和缺失项':'校验并补导',()=>repeat('retry'),active,retry?'fx-btn-primary':''),
      action('增量导出',()=>repeat('incremental'),active),
      action('重新导出全部',()=>repeat('full'),active),
      action('创建工作流',()=>workflow(batch.rows,batch.formats),active)),
    ready&&h('div',{className:'fg-box fg-stack'},
      h('code',null,batch.path),
      h('div',{className:'fg-line'},
        action('打开文件夹',()=>perform(()=>model.request('folder',{id:batch.id})),pending),
        action('复制清单路径',()=>copy(batch.path),pending),
        action('复制整批分析指令',()=>copy(promptFor(batch)),pending,model.canDraft?'':'fx-btn-primary'),
        model.canDraft?action('交给 Codex',()=>perform(async()=>show(await model.projects())),pending,'fx-btn-primary'):
          h('small',null,'当前 Flowx 未提供项目草稿，请复制分析指令到 Codex。')),
      projects.length>0&&h('div',{className:'fg-line'},
        h('select',{'aria-label':'Codex 项目',value:project,onChange:e=>select(e.target.value)},
          h('option',{value:''},'选择项目'),projects.map(p=>h('option',{key:p.id,value:p.id},p.name+' · '+p.cwd))),
        action('打开只读草稿',()=>perform(()=>model.draft(project,batch)),pending||!project),h('small',null,'由你检查后发送'))),
    notice&&h('span',{role:'status'},notice),error&&h('div',{role:'alert'},error),
    batch.rows.map(row=>h(Result,{key:row.position,model,batch,row,inspect,compare,copy,perform,browse})))
}

export function History({model,session,busy,id,open,...props}) {
  const [list,setList]=useState([])
  const [batch,setBatch]=useState()
  const [attempt,retry]=useState(0)
  const [error,report]=useState('')
  const job=session.active
  useEffect(()=>{
    const controller=new AbortController()
    const signal=controller.signal
    report('')
    model.request('batch',id?{type:'detail',id}:{type:'list'},signal).then(result=>{
      if (signal.aborted) return
      if (id) setBatch(result.batch)
      else setList(result.batches)
    }).catch(e=>{if(!signal.aborted)report(friendly(e))})
    return ()=>controller.abort()
  },[id,attempt,job?.id,job?.done,job?.failed])
  // 小批次可能在两次会话轮询之间完成，详情和列表都要再取一次终态。
  useEffect(()=>{
    const running=id?batch?.id===id&&batch.status==='running':list.some(entry=>entry.status==='running')
    if (job||!running||error) return
    const timer=setTimeout(()=>retry(value=>value+1),800)
    return ()=>clearTimeout(timer)
  },[id,batch,list,job,error])
  return h('section',{className:'fg-stack'},
    h('div',{className:'fg-line fg-spread'},id?action('返回全部批次',()=>open(null)):h('h2',null,'导出记录'),action('刷新',()=>retry(attempt+1))),
    error&&h('div',{role:'alert'},error),
    id?(batch?.id===id&&h(Batch,{key:id,...props,model,batch,web:session.web,active:busy||Boolean(job)||batch.status==='running'})):
    list.length?list.map(entry=>h('button',{key:entry.id,type:'button',className:'fg-record',onClick:()=>open(entry.id)},
      h('b',null,date.format(new Date(entry.created))+' · '+strategies[entry.strategy]),
      h('span',null,progress(entry)))):
    h('p',null,'暂无导出记录。已保存的画板将按批次显示在这里。'))
}
