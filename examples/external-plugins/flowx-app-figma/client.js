import {createElement as h,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {css, workspace} from './client.modules/style.js'
import {createWorkspace, mergePlan} from './client.modules/workspace.js'
import {Browser, Login} from './client.modules/browser.js'
import {Document, Pair} from './client.modules/sources.js'
import {History, Thumbnail, progress} from './client.modules/history.js'
import {Inspector, Comparison, dimensions} from './client.modules/inspector.js'
import {design, formats, identity, presets, selection} from './client.modules/design.js'
import {action, createModel, friendly, settings} from './client.modules/model.js'
import {messages} from './client.modules/messages.js'

export const inject=[]
const pages={editor:'当前选区',links:'链接与需求',history:'导出记录'}

export function apply(ctx) {
  const workspaceState=createWorkspace()
  ctx.effect(()=>()=>workspaceState.clear())
  function render({app,el,icon,manage,post}){
    const node=el('section','fx-figma')
    const panel=el('div')
    const model=createModel(ctx,app,post,workspaceState)
    node.append(el('style','',css+workspace),panel)
    const root=createRoot(panel)
    root.render(h(Session,{model,workspaceState,manage}))
    const dispose=ctx.effect(()=>()=>{root.unmount();model.dispose();node.remove()})
    return {node,dispose,restoreOnReturn:true}
  }
  render.openOnConnect=true
  ctx.provide('apps.view.figma',render)
}

// 只有面板在前台才接收当前文件和批次进度。轮询不启动浏览器，不携带设计图像。
function Session({model,workspaceState,manage}){
  const [session,set]=useState()
  const [options,load]=useState()
  const [error,report]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    let stopped=false,timer,pending=false
    async function check(){
      if (stopped||pending||document.hidden) return
      pending=true
      clearTimeout(timer)
      let delay=1200
      try {
        const current=await model.session()
        if (stopped) return
        if (current.active) delay=550
        set(current)
        report('')
      } catch(e){
        if (stopped) return
        if (e.code==='LOCAL_DISCONNECTED') {workspaceState.clear();set(null)}
        delay=4500
        report(friendly(e))
      } finally {
        pending=false
        if (!stopped) timer=setTimeout(check,delay)
      }
    }
    model.load().then(value=>{if(!stopped)load(value)}).catch(()=>{
      if(!stopped)load({...settings(),unavailable:true})
    })
    check()
    document.addEventListener('visibilitychange',check)
    return ()=>{stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',check)}
  },[attempt])
  const saved=session&&workspaceState.resume(session.revision)
  return h('div',null,
    error&&h('div',{role:'alert'},error,action('重试',()=>retry(n=>n+1)),action('管理连接',manage)),
    saved&&options?h(Workspace,{key:session.revision,model,saved,session,options,manage}):
    !error&&h('p',{role:'status'},'正在打开本机工作区…'))
}

function Options({value,change,selected,outputs,active,run,workflow,blocked,web}) {
  const preset=value.preset
  const disabled=!selected.length||!outputs.length||blocked
  return h('aside',{className:'fg-stack fg-options'},
    h('h2',null,'导出用途'),
    Object.entries(presets).map(([key,item])=>h('label',{key,className:'fg-option'},
      h('input',{type:'radio',name:'design-purpose',value:key,checked:preset===key,onChange:()=>change({...value,preset:key})}),
      h('span',null,h('b',null,item.title),h('small',null,item.hint)))),
    preset==='custom'&&h('div',{className:'fg-stack'},Object.entries(formats).map(([key,label])=>
      h('label',{key,className:'fg-check'},h('input',{type:'checkbox',checked:value.custom.includes(key),
        onChange:e=>change({...value,custom:e.target.checked?[...value.custom,key]:value.custom.filter(item=>item!==key)})}),label))),
    web>0&&h('div',{className:'fg-warning'},web+' 个画板走只读网页。可用格式取决于导出权限，无法还原转曲字体、完整组件或独立图标。'),
    blocked&&h('div',{role:'alert'},'请检查素材选择或连接编辑器后再导出独立切图。'),
    h('small',null,'下载 / Figma Captures / Flowx'),
    action(selected.length?'导出 '+selected.length+' 个画板':'请选择画板',run,active||disabled,'fx-btn-primary'),
    action('创建手动工作流',workflow,active||disabled))
}

function Board({model,row,checked,toggle,inspect,active,browse,picks,pair,markPage}) {
  const target=selection(row.url)
  const editor=row.mode==='plugin'
  return h('article',{className:'fg-board','data-selected':checked},
    h('label',{className:'fg-check'},h('input',{type:'checkbox',checked,onChange:toggle}),row.name||'图层 '+target.nodeId),
    h(Thumbnail,{model,url:row.url,source:row.mode,enabled:!active,markPage}),
    h('small',null,[target.fileKey,editor?'编辑器':'网页',dimensions(row),target.version&&'版本 '+target.version].filter(Boolean).join(' · ')),
    h('div',{className:'fg-line'},
      action('检查图层',()=>inspect('layout'),active,'fx-btn-sm'),
      editor&&action(picks?.parts?'已选素材 '+picks.parts.length:'选切图',()=>inspect('parts'),active,'fx-btn-sm'),
      !editor&&!target.version&&action('配对',()=>pair(row.url),false,'fx-btn-sm'),
      action('网页打开',()=>browse(row.url),false,'fx-btn-sm')))
}

function Workspace({model,saved,session,options,manage}) {
  const [page,go]=useState(saved.page??'editor')
  const [fileKey,chooseFile]=useState(saved.fileKey)
  const [text,edit]=useState(saved.text??'')
  const [plan,replace]=useState(saved.plan??{rows:[],files:[],skipped:0})
  const [excluded,exclude]=useState(saved.excluded??[])
  const [picks,chooseParts]=useState(saved.picks??{})
  const [selectedBatch,selectBatch]=useState(saved.selectedBatch)
  const [choice,change]=useState(options)
  const [overlay,show]=useState(()=>saved.browsing&&saved.browser?.revision===session.webRevision?{type:'browser'}:null)
  const [busy,wait]=useState(false)
  const [error,report]=useState(options.unavailable?messages.PREFERENCES:'')
  const [refresh,update]=useState(0)
  const current=session.files.find(file=>file.key===fileKey)??session.files[0]
  const editor=page==='editor'
  function resolveBoard(row){
    const target=selection(row.url)
    return {...row,mode:!target.version&&session.files.some(file=>file.key===target.fileKey)?'plugin':'web'}
  }
  const rows=(editor?current?.nodes??[]:plan.rows).map(resolveBoard)
  const selected=rows.filter(row=>!excluded.includes(identity(row.url)))
  const outputs=choice.preset==='custom'?choice.custom:presets[choice.preset].formats
  const web=selected.filter(row=>row.mode==='web').length
  function unavailable(list){
    if (!outputs.includes('assets')) return false
    return list.some(row=>{
      const parts=picks[identity(row.url)]?.parts
      return row.mode==='web'&&Boolean(parts) || outputs.length===1&&(row.mode==='web'||parts?.length===0)
    })
  }
  const blocked=unavailable(selected)
  const active=Boolean(session.active||busy)
  const browser=useRef(saved.browser?.revision===session.webRevision?saved.browser:{revision:session.webRevision})
  const writing=useRef(0)
  useLayoutEffect(()=>{
    Object.assign(saved,{page,fileKey,text,plan,excluded,picks,selectedBatch,browser:browser.current,browsing:overlay?.type==='browser'})
  },[page,fileKey,text,plan,excluded,picks,selectedBatch,overlay])
  useLayoutEffect(()=>{
    if (browser.current.revision!==session.webRevision) {
      browser.current.view=undefined
      browser.current.revision=session.webRevision
      // 其他窗口重新认证或注销时，同时撤下正在显示的旧网页。
      show(current=>current?.type==='browser'?null:current)
    }
  },[session.webRevision])
  function navigate(next){
    report('')
    show(null)
    go(next)
  }
  function openBatch(id){
    selectBatch(id)
    navigate('history')
  }
  function preferences(value){
    change(value)
    const revision=++writing.current
    model.save(settings(value)).catch(()=>{if(revision===writing.current)report(messages.SETTINGS)})
  }
  function pair(url=''){show({type:'pair',url})}
  function login(){show({type:'login'})}
  function browse(url){
    browser.current.next=url
    browser.current.pendingFile=url
    show({type:session.web||session.resume?'browser':'login',browse:true})
  }
  function markPage(url){
    replace(previous=>mergePlan(previous,{urls:[],files:[url],skipped:1}))
    navigate('links')
  }
  function accept(input,pendingFile){
    const {urls}=input
    replace(previous=>mergePlan(previous,input,pendingFile))
    exclude(previous=>previous.filter(key=>!urls.some(url=>identity(url)===key)))
    navigate('links')
  }
  function inspect(target){show({type:'inspect',target})}
  async function workflow(list,formats){
    if (active) return
    wait(true);report('')
    try {await model.workflow(list,formats)} catch(e){report(friendly(e))}
    finally{wait(false)}
  }
  async function start(input){
    if (active) return
    wait(true);report('')
    try {
      const result=await model.enqueue('batch',{type:'start',...input})
      openBatch(result.id)
    } catch(e){report(friendly(e))}
    finally{wait(false)}
  }
  function plannedRows(list){
    return list.map(row=>{
      const parts=outputs.includes('assets')&&picks[identity(row.url)]
      return {url:row.url,mode:row.mode,...(parts?.parts?parts:{})}
    })
  }
  function run(list){
    if (!outputs.length) {report(messages.FORMAT);return}
    const items=plannedRows(list)
    const input={rows:items,formats:outputs,skipped:page==='links'?plan.skipped:0}
    if (items.some(row=>row.mode==='web')&&!session.web&&!session.resume){
      show({type:'login',resume:input})
      return
    }
    start(input)
  }
  const close=()=>show(null)
  function content(){
    if (overlay?.type==='pair') return h(Pair,{model,initial:overlay.url,files:session.files,close,
      done:key=>{chooseFile(key);navigate('editor')}})
    if (overlay?.type==='login') return h('div',{className:'fg-stack'},
      h('div',{className:'fg-line fg-spread'},h('h2',null,'登录 Figma 网页'),action('返回',close)),
      h(Login,{request:model.request,confirm:async revision=>{
        browser.current.revision=revision
        browser.current.view=undefined
        if (overlay.browse) show({type:'browser'})
        else {close();if (overlay.resume) await start(overlay.resume)}
      }}))
    if (overlay?.type==='browser') return h(Browser,{saved:browser.current,request:model.request,back:close,exporting:active,
      purpose:presets[choice.preset].title,
      login:()=>show({type:'login',browse:true}),add:urls=>accept({urls},browser.current.pendingFile),
      download:urls=>{
        const list=urls.map(url=>resolveBoard({url}))
        if (!outputs.length||unavailable(list)) {
          accept({urls},browser.current.pendingFile)
          report(outputs.length?messages.UNAVAILABLE:messages.FORMAT)
        } else run(list)
      }})
    if (overlay?.type==='inspect'){
      const target=overlay.target,key=identity(target.url)
      return h(Inspector,{model,target,picks:picks[key],close,login,markPage,
        choose:target.ref?undefined:value=>chooseParts(previous=>({...previous,[key]:value}))})
    }
    if (overlay?.type==='compare') return h(Comparison,{model,...overlay.value,close})
    if (page==='history') return h(History,{key:refresh,model,session,busy,id:selectedBatch,open:openBatch,start,inspect,
      compare:value=>show({type:'compare',value}),workflow,login,pair,browse})
    const inputs=editor?h('div',{className:'fg-line fg-spread'},
      current?h('div',{className:'fg-line'},
        session.files.length>1?h('select',{'aria-label':'已配对文件',value:current.key,onChange:e=>chooseFile(e.target.value)},
          session.files.map(file=>h('option',{key:file.key,value:file.key},file.name))):h('h2',null,current.name),
        h('small',null,current.page?current.page+' · 跟随选区':'正在同步选区…'),action('刷新预览',()=>update(n=>n+1),active,'fx-btn-sm')):
        h('h2',null,'在 Figma 中选择画板'),
      action(current?'连接其他文件':'连接编辑器',()=>pair(),false,current?'':'fx-btn-primary')):
      h(Document,{model,text,edit,accept,files:plan.files,skipped:plan.skipped,browse,
        clear:()=>{replace({rows:[],files:[],skipped:0});edit('');exclude([]);chooseParts({})}})
    const empty=editor?(current?'在编辑器中点选或框选画板，选区会自动同步。':'运行配套插件即可同步选区。只有查看权限时，可粘贴链接或浏览网页。'):
      '画板会按文件、分支和版本自动去重。'
    return h('div',{className:'fg-stack'},inputs,
      !rows.length?h('div',{className:'fg-empty'},h('p',null,empty),
        h('div',{className:'fg-line'},editor&&action('粘贴链接或导入需求',()=>navigate('links')),action('浏览 Figma',()=>browse()))):
      h('div',{className:'fg-layout'},
        h('div',{className:'fg-stack'},
          h('div',{className:'fg-line fg-spread'},h('b',null,'已选 '+selected.length+' / '+rows.length+' 个画板'),
            h('div',{className:'fg-line'},
              action(selected.length===rows.length?'取消全选':'全选',()=>exclude(selected.length===rows.length?rows.map(row=>identity(row.url)):[])),
              editor&&action('加入需求清单',()=>accept({urls:selected.map(row=>row.url)}),!selected.length))),
          h('div',{className:'fg-boards'},rows.map(row=>{
            const key=identity(row.url), checked=!excluded.includes(key)
            return h(Board,{key:key+row.mode+refresh+(editor?current.revision:''),row,checked,model,browse,active,pair,markPage,picks:picks[key],
              inspect:tab=>inspect({url:row.url,tab}),toggle:()=>exclude(checked?[...excluded,key]:excluded.filter(id=>id!==key))})
          }))),
        h(Options,{value:choice,change:preferences,outputs,selected,active,web,blocked,run:()=>run(selected),workflow:()=>workflow(plannedRows(selected),outputs)})))
  }
  const job=session.active
  return h('div',{className:'fg-work'},
    h('header',{className:'fg-line fg-spread'},h('div',{className:'fg-line'},h('h1',null,'Figma'),
      h('small',{className:session.files.length?'fg-online':''},session.files.length?'编辑器 · '+session.files.length+' 个文件':'未配对编辑器'),
      h('small',null,session.web?'网页已登录':session.resume?'网页待验证':'网页未登录')),
      h('div',{className:'fg-line'},!session.web&&action('登录网页',login,active),action('浏览 Figma',()=>browse()),action('管理',manage))),
    h('nav',{className:'fg-tabs','aria-label':'设计工作区'},Object.entries(pages).map(([key,title])=>
      h('button',{key,type:'button','aria-pressed':key===page&&!overlay,onClick:()=>key==='history'?openBatch(null):navigate(key)},title))),
    job&&h('div',{className:'fg-line fg-job'},
      h('span',{role:'status'},progress(job)),h('progress',{max:job.total,value:job.done+job.failed,'aria-label':'批次进度'}),
      action('查看任务',()=>openBatch(job.id)),action('停止',()=>model.request('batch',{type:'cancel',id:job.id}).catch(e=>report(friendly(e))))),
    error&&h('div',{role:'alert'},error,action('关闭',()=>report(''))),content())
}
