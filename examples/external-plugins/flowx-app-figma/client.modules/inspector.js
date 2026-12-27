import { createElement as h, useEffect, useState } from 'react'
import { partKey, selection } from './design.js'
import { action, friendly, picture } from './model.js'
import { Canvas } from './canvas.js'

const tabs={ layout:'布局',typography:'文字',paints:'颜色',bindings:'组件与变量',parts:'图标与切图' }
const labels={
  characters:'文字',styleRuns:'分段文字样式',fontFamily:'字体',fontWeight:'字重',fontSize:'字号',fontStyle:'字形',lineHeightPx:'行高 px',
  letterSpacing:'字距',lineHeight:'行高',styleOverrideTable:'混排样式',characterStyleOverrides:'字符样式序号',
  fills:'填充',strokes:'描边',strokeWeight:'描边粗细',opacity:'透明度',effects:'效果',itemSpacing:'间距',
  layoutMode:'自动布局',paddingTop:'上内边距',paddingBottom:'下内边距',paddingLeft:'左内边距',paddingRight:'右内边距',
  layoutSizingHorizontal:'横向尺寸',layoutSizingVertical:'纵向尺寸',cornerRadius:'圆角',rectangleCornerRadii:'各角半径',
  absoluteBoundingBox:'位置与尺寸',componentId:'组件',componentProperties:'实例属性',variantProperties:'变体',
  boundVariables:'变量绑定',styles:'样式引用',width:'宽度',height:'高度',constraints:'约束',
}
export function dimensions(row) {
  return Number.isFinite(row.width)&&Number.isFinite(row.height)?Math.round(row.width)+' × '+Math.round(row.height):''
}

// 根据导出边界定位真实图层。SVG 结构与编辑器节点不等价，不能把路径当成可选节点。
export function boxes(index) {
  const root=index.layout[0]?.absoluteBoundingBox
  if (index.mode!=='plugin'||!root?.width||!root.height) return []
  const layers=[],hidden=new Set()
  for (const row of index.layout) {
    const box=row.absoluteBoundingBox
    if (row.visible===false || hidden.has(row.parentId)) { hidden.add(row.nodeId);continue }
    if (!box?.width||!box.height) continue
    layers.push({ id:row.nodeId,parent:row.parentId,name:row.name,x:(box.x-root.x)/root.width,
      y:(box.y-root.y)/root.height,w:box.width/root.width,h:box.height/root.height })
  }
  return layers
}

function valueView(value) {
  if (value===undefined) return '—'
  if (value===null || typeof value!=='object') return String(value)
  return h('pre',null,JSON.stringify(value,null,2))
}

function Attributes({ row }) {
  const fields=Object.entries(row).filter(([key])=>!['nodeId','name','type','parentId','visible'].includes(key))
  return h('div',{className:'fg-fields'},fields.length?fields.map(([key,value])=>{
    const colors=Array.isArray(value)?value.filter(fill=>fill?.color && fill.type==='SOLID'):[]
    return h('div',{key},h('small',null,labels[key]??key),
      colors.map((fill,i)=>{
        const {r,g,b}=fill.color
        const hex='#'+[r,g,b].map(n=>Math.round(n*255).toString(16).padStart(2,'0')).join('').toUpperCase()
        return h('span',{key:i,className:'fg-swatch'},h('i',{style:{backgroundColor:hex}}),hex)
      }),valueView(value))
  }):h('small',null,'未提供更多属性'))
}

// 未展开时不创建完整的属性表。大型画板只对展开或定位的图层解析颜色和嵌套字段。
function LayerDetails({row,focus,pick}) {
  const [expanded,show]=useState(false)
  return h('details',{open:Boolean(focus)||expanded,onToggle:event=>show(event.currentTarget.open)},
    h('summary',null,row.name+' · '+row.type+' · '+row.nodeId),
    !focus&&action('定位图层',()=>pick(row.nodeId)),(focus||expanded)&&h(Attributes,{row}))
}

// 素材缩略图按页加载，分页不会限制导出数量。只将勾选的节点键交给主机。
function Parts({ data, model, target, picks, choose }) {
  const [page,setPage]=useState(0)
  const [images,show]=useState({})
  const [error,report]=useState('')
  const parts=data.parts, keys=parts.map(partKey)
  const stale=picks?.parts&&picks.fingerprint!==data.fingerprint
  const chosen=new Set(picks?.parts?keys.filter(key=>picks.parts.includes(key)):keys)
  const visible=parts.slice(page*12,page*12+12)
  useEffect(()=>{
    const controller=new AbortController()
    const signal=controller.signal
    report('')
    show({})
    async function load(){
      if (!visible.length) return
      if (!target.ref) {
        const result=await model.enqueue('media',{url:target.url,parts:visible},signal)
        if (!signal.aborted) show(result.images)
        return
      }
      for (const part of visible) {
        if (!part.file) continue
        const result=await model.request('media',{ref:target.ref,kind:'media',format:part.format,nodeId:part.nodeId},signal)
        if (!signal.aborted) show(current=>({...current,[partKey(part)]:result.image}))
      }
    }
    load().catch(e=>{if(!signal.aborted)report(friendly(e))})
    return ()=>controller.abort()
  },[page,data])
  if (data.mode==='web') return h('p',{className:'fg-warning'},'网页未提供独立图标清单，不能据此确定图标数量。')
  if (!parts.length) return h('p',null,'没有检测到可用素材。')
  const change=set=>choose?.({fingerprint:data.fingerprint,parts:set.size===keys.length?undefined:[...set]})
  return h('section',{className:'fg-stack'},
    stale&&choose&&h('div',{className:'fg-warning'},'画板已更新，请复核仍可用的素材。',
      action('确认当前选择',()=>change(chosen))),
    h('div',{className:'fg-line'},choose?'已选 '+chosen.size+' / '+keys.length:'共 '+keys.length+' 项',
      choose&&action(chosen.size===keys.length?'取消全选':'全选',()=>change(new Set(chosen.size===keys.length?[]:keys))),
      parts.length>12&&action('上一页',()=>setPage(page-1),!page),
      parts.length>12&&action('下一页',()=>setPage(page+1),(page+1)*12>=parts.length)),
    error&&h('div',{role:'alert'},error),
    h('div',{className:'fg-media'},visible.map(part=>{
      const key=partKey(part),image=images[key]
      return h('label',{key},
        choose&&h('input',{type:'checkbox',checked:chosen.has(key),onChange:()=>{
          chosen.has(key)?chosen.delete(key):chosen.add(key)
          change(chosen)
        }}),
        image?h('img',{src:picture({format:part.format,image}),alt:part.name}):
          h('small',null,part.file===null||image===null?'缺失':'加载中…'),
        h('span',null,part.name),h('small',null,part.format.toUpperCase()+' '+dimensions(part)))
    })))
}

export function Inspector({ model, target, picks, choose, close, login, markPage }) {
  const [data,setData]=useState()
  const [error,report]=useState()
  const [tab,switchTab]=useState(target.tab??'layout')
  const [focus,select]=useState()
  const [search,filter]=useState('')
  const [attempt,reload]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    const signal=controller.signal
    async function load() {
      const {ref,url}=target
      const value=await model.enqueue('inspect',{ref,url},signal)
      if (signal.aborted) return
      if (ref || value.mode==='plugin') {
        try {
          const preview=await model.enqueue('thumbnail',{ref,url,kind:'image'},signal)
          Object.assign(value,{image:preview.image,format:preview.format})
        } catch { /* 缺图时仍可检查完整属性。 */ }
      }
      if (!signal.aborted) setData(value)
    }
    load().catch(e=>{
      if (signal.aborted) return
      if (e.code==='PAGE_LINK') markPage(target.url)
      else report(e)
    })
    return ()=>controller.abort()
  },[attempt,target])
  function pick(id) {
    select(id)
    if (id) switchTab(['typography','bindings','paints','layout'].find(key=>data[key].some(row=>row.nodeId===id))??'layout')
  }
  const layers=data?boxes(data):[]
  const layer=layers.find(item=>item.id===focus)
  const url=target.url
  const selected=layer?new URL(url):null
  if (selected) selected.searchParams.set('node-id',layer.id)
  const query=search.trim().toLowerCase()
  const shown=data&&tab!=='parts'?data[tab].filter(row=>focus?row.nodeId===focus:
    !query||[row.name,row.nodeId,row.characters,row.text,row.type].some(value=>typeof value==='string'&&value.toLowerCase().includes(query))):[]
  return h('div',{className:'fg-stack'},
    h('div',{className:'fg-line fg-spread'},h('h2',null,'设计检查 · '+(data?.layout[0]?.name??selection(url).nodeId)),action('返回',close)),
    error?h('div',{role:'alert'},friendly(error),['AUTH','CHROME_MISSING'].includes(error.code)&&action('登录网页',login),
      action('重试',()=>{report(null);reload(attempt+1)})):!data?h('p',{role:'status'},'正在读取图层…'):
    h('div',{className:'fg-inspect'},
      h('section',{className:'fg-stack'},
        data.image&&layers.length&&data.format!=='svg'?h(Canvas,{
          view:{source:url,image:data.image,layers,urls:selected?[selected.href]:[]},
          change:view=>pick(view.urls.length?selection(view.urls.at(-1)).nodeId:undefined),
          inspect:true,
        }):data.image?h('img',{className:'fg-inspect-image',src:picture(data),alt:'画板预览'}):h('small',null,'无整板预览，可在右侧查看图层。'),
        h('small',null,data.mode==='plugin'?'点选预览中的控件，或在图层列表中定位。':'网页 SVG 只能检查可见结构。'),
        data.warnings?.map(text=>h('div',{className:'fg-warning',key:text},text))),
      h('section',{className:'fg-stack'},
        h('div',{className:'fg-line'},
          Object.entries(tabs).map(([key,title])=>h('button',{type:'button',key,className:'fx-btn fx-btn-sm',
            'aria-pressed':key===tab,onClick:()=>switchTab(key)},title))),
        focus&&h('div',{className:'fg-line'},data.layout.find(row=>row.nodeId===focus)?.name,action('显示全部图层',()=>select(undefined))),
        !focus&&tab!=='parts'&&h('input',{type:'search','aria-label':'搜索图层',placeholder:'搜索图层名称、文字或节点编号',
          value:search,onChange:event=>filter(event.target.value)}),
        tab==='parts'?h(Parts,{data,model,target,picks,choose}):
          h('div',{className:'fg-tree fx-scroll'},
            !shown.length&&h('small',null,'当前范围未读取到此类属性。'),
            shown.map(row=>h(LayerDetails,{key:tab+row.nodeId,row,focus,pick})),
            tab==='bindings'&&['components','componentSets','styles','variables'].map((key,i)=>data[key]&&
              h('details',{key},h('summary',null,['组件','组件集','样式','变量'][i]),valueView(data[key])))))))
}

// 预览与属性差异独立读取。只保存 JSON 时仍能比较属性。
function VersionPreview({model,reference,title}) {
  const [source,show]=useState()
  useEffect(()=>{
    const controller=new AbortController()
    model.request('thumbnail',{ref:reference,kind:'image'},controller.signal)
      .then(value=>show(picture(value))).catch(()=>{if(!controller.signal.aborted)show(null)})
    return ()=>controller.abort()
  },[reference])
  return h('div',{className:'fg-stack'},
    h('small',null,title+' · '+new Date(reference.created).toLocaleString()),
    source?h('img',{className:'fg-inspect-image',src:source,alt:title}):source===null&&h('small',null,'无整板预览'))
}

export function Comparison({ model, before, after, close }) {
  const [changes,show]=useState()
  const [error,report]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    model.request('compare',{before,after},controller.signal).then(result=>show(result.changes))
      .catch(e=>{if(!controller.signal.aborted)report(friendly(e))})
    return ()=>controller.abort()
  },[before,after])
  return h('section',{className:'fg-stack'},h('div',{className:'fg-line fg-spread'},
    h('h2',null,'版本对比'),action('返回',close)),error&&h('div',{role:'alert'},error),
    h('div',{className:'fg-diff'},h(VersionPreview,{model,reference:before,title:'之前'}),
      h(VersionPreview,{model,reference:after,title:'之后'})),
    !changes&&!error&&h('p',{role:'status'},'正在比较两个版本…'),
    changes&&h('div',{className:'fg-line'},'新增 '+changes.filter(c=>c.type==='added').length+' · 删除 '+
      changes.filter(c=>c.type==='removed').length+' · 修改 '+changes.filter(c=>c.type==='changed').length),
    changes?.map(item=>h('details',{key:item.id},h('summary',null,
      ({added:'新增',removed:'删除',changed:'修改'})[item.type]+' · '+item.name+' · '+item.id),
      item.fields.map(field=>h('div',{key:field.key},h('b',null,labels[field.key]??field.key),
        h('div',{className:'fg-diff'},h('div',null,h('small',null,'之前'),valueView(field.before)),
          h('div',null,h('small',null,'之后'),valueView(field.after))))))))
}
