import {createElement as h,useEffect,useRef,useState} from 'react'
import {CaptureError,design} from './design.js'
import {messages} from './messages.js'
import {action,friendly} from './model.js'

export function Pair({model,initial,files,done,close}) {
  const owner=useRef()
  const [url,setUrl]=useState(initial)
  const [ticket,set]=useState()
  const [feedback,show]=useState('')
  const [busy,wait]=useState(false)
  const [error,report]=useState('')
  let target
  try {target=design(url,true)} catch { /* 等待输入完整的选区地址。 */ }
  useEffect(()=>{
    if (ticket && files.some(file=>file.key===ticket.key&&file.connection!==ticket.previous)) done(ticket.key)
  },[ticket,files])
  useEffect(()=>{
    if (!ticket) return
    const timer=setTimeout(()=>{set(null);show('配对码已过期，请重新生成。')},180000)
    return ()=>clearTimeout(timer)
  },[ticket])
  async function generate(){
    wait(true);report('');show('')
    try {
      const result=await model.request('pair',{url})
      set({code:result.code,key:target.fileKey,previous:files.find(file=>file.key===target.fileKey)?.connection})
    } catch(e){report(friendly(e))} finally {wait(false)}
  }
  return h('section',{className:'fg-box fg-stack',ref:owner},
    h('div',{className:'fg-line fg-spread'},h('h2',null,'连接编辑器'),action('返回',close)),
    h('p',null,'在 Figma 桌面端导入 figma-bridge/manifest.json，在对应文件运行「Flowx · 设计导出」。'),
    h('div',{className:'fg-line'},
      h('input',{placeholder:'粘贴当前文件中的任意选区链接','aria-label':'配对选区链接',value:url,disabled:busy,
        onChange:e=>{setUrl(e.target.value);set(null);show('');report('')}}),
      action('生成一次性配对码',generate,busy||!target||Boolean(target.version),'fx-btn-primary')),
    url&&!target&&h('small',null,'需要含 node-id 的设计链接。'),
    target?.version&&h('small',null,'历史版本仅支持网页查看。'),
    ticket&&h('div',{className:'fg-stack'},
      h('div',{className:'fg-line'},h('input',{readOnly:true,value:ticket.code,'aria-label':'配对码',onFocus:e=>e.target.select()}),
        action('复制配对码',async()=>show(await model.copy(owner.current,ticket.code)))),
      h('small',null,'请核对当前文件，再将配对码填入插件。三分钟内有效，连接成功后自动显示选区。')),
    feedback&&h('div',{role:'status'},feedback),error&&h('div',{role:'alert'},error))
}

// 使用浏览器提供的文件内容，不把浏览器伪路径解释为主机绝对路径。
async function upload(file){
  if (!file || file.size>8*1024*1024) throw new CaptureError('DOCUMENT')
  const bytes=new Uint8Array(await file.arrayBuffer())
  let data=''
  for (let i=0;i<bytes.length;i+=16384) data+=String.fromCharCode(...bytes.subarray(i,i+16384))
  return {file:{name:file.name,bytes:btoa(data)}}
}

export function Document({model,text,edit,accept,files,skipped,browse,clear}) {
  const [picker,pick]=useState(false)
  const [busy,wait]=useState(false)
  const [error,report]=useState('')
  const active=useRef()
  const file=useRef()
  useEffect(()=>()=>active.current?.abort(),[])
  async function parse(value,localFile){
    active.current?.abort()
    const job=active.current=new AbortController()
    wait(true);report('')
    try {
      const input=localFile?await upload(localFile):value
      const plan=await model.request('requirements',input,job.signal)
      if (!job.signal.aborted) accept(plan)
    } catch(e){if(!job.signal.aborted)report(friendly(e))}
    finally {if(active.current===job)wait(false)}
  }
  return h('section',{className:'fg-box fg-stack',
    onDragOver:e=>e.preventDefault(),onDrop:e=>{
      const list=e.dataTransfer.files
      if (!list.length) return
      e.preventDefault()
      if(list.length!==1){active.current?.abort();wait(false);report('请每次导入一份需求文档。');return}
      parse(null,list[0])
    }},
    h('textarea',{rows:3,value:text,placeholder:'粘贴选区链接、需求正文，或拖入一份需求文档','aria-label':'链接或需求正文',
      onChange:e=>{active.current?.abort();wait(false);report('');edit(e.target.value)},
      onPaste:e=>{
        const content=e.clipboardData.getData('text/plain')
        const field=e.currentTarget
        if (!content || (text.trim() && (field.selectionStart!==0 || field.selectionEnd!==text.length))) return
        e.preventDefault();edit(content);parse({text:content})
      }}),
    h('input',{hidden:true,ref:file,type:'file',accept:'.md,.txt,.json,.html,.htm,.docx',onChange:e=>{
      const value=e.target.files?.[0]
      if (value) parse(null,value)
      e.target.value=''
    }}),
    h('div',{className:'fg-line'},
      action(busy?'正在识别…':'识别并加入',()=>parse({text}),busy||!text.trim(),'fx-btn-primary'),
      action('导入文档',()=>file.current.click(),busy),
      model.FilePicker&&action('选择主机文件',()=>pick(true),busy),
      action('清空列表',()=>{report('');clear()},busy),h('small',null,'TXT / MD / HTML / JSON / DOCX · 8 MiB')),
    picker&&h(model.FilePicker,{mode:'file',onClose:path=>{pick(false);if(path)parse({path})}}),
    h('small',null,'Chrome 框选多项后，点「Figma 画板提取」→「复制选区链接」，再粘贴到这里。'),
    skipped>files.length&&h('small',{className:'fg-warning'},'本次有 '+(skipped-files.length)+' 个链接缺少有效选区。'),
    files.map(url=>{
      const target=design(url)
      return h('div',{key:url,className:'fg-box fg-stack'},
        h('strong',null,target.nodeId?'页面 '+target.nodeId+' · 待选画板':target.fileKey+' · 待选画板'),
        target.nodeId&&h('small',null,messages.PAGE_LINK),
        h('div',{className:'fg-line'},action(target.nodeId?'在本页框选':'打开文件补选',()=>browse(url),false,'fx-btn-primary')))
    }),
    error&&h('div',{role:'alert'},error))
}
