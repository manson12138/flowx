import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBatches, planRows } from '../batches.mjs'
import { candidates, compareDesign, fingerprint, inspection } from '../inspect.mjs'
import { readSnapshot } from '../snapshot.mjs'
import { partKey, selection } from '../client.modules/design.js'

const url='https://www.figma.com/design/Demo/Frames?node-id=3-4'
const signal=new AbortController().signal
const preview='iVBORw0KGgo='
const image='<svg />'
function tree(count=2) {
  return { id:'3:4',name:'Example',type:'FRAME',children:Array.from({length:count},(_,index)=>({
    id:'4:'+index,type:'VECTOR',name:'icon',absoluteBoundingBox:{x:0,y:0,width:20,height:20},
  })) }
}

async function setup(t,count) {
  const root=await mkdtemp(join(tmpdir(),'design-batch-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const storage=new Map()
  const calls=[]
  const document=tree(count)
  const bridge={
    connected:()=>true,fail:new Set(),
    async run(target,action,abort,formats,parts) {
      abort.throwIfAborted()
      calls.push({action,parts,formats})
      if (target.nodeId!=='3:4') throw Object.assign(new Error(),{code:'NODE'})
      if (action==='inspect') return {document:structuredClone(document),icons:[],assets:[]}
      if (action==='capture') return {preview,frame:image}
      return {icons:parts.map(part=>({...part,svg:this.fail.has(part.nodeId)?null:image})),assets:[]}
    },
  }
  const web={capture:assert.fail}
  const service=createBatches({storage,root,bridge,web})
  return {root,service,calls,bridge,storage,document,web}
}

test('配对来源和分支版本固定，跳过隐藏层和图标内部的重复路径',()=>{
  const rows=planRows([{url},{url:url+'&t=unused'},{url:url+'&version-id=3'}],{connected:target=>!target.version})
  assert.deepEqual(rows.map(row=>row.mode),['plugin','web'])
  const doc=tree()
  doc.children[0].visible=false
  doc.children[1].children=[{...doc.children[1],id:'7:1'}]
  assert.deepEqual(candidates(doc).map(partKey),['svg/4:1'])
  assert.equal(inspection({document:doc},'web').parts.length,0)
  assert.equal(fingerprint({document:{a:1,b:2}}),fingerprint({document:{b:2,a:1}}))
})

test('混排文字保留原表和连续片段，字符索引不匹配时不推断样式',()=>{
  const document={id:'2:4',type:'TEXT',characters:'甲🌿乙',style:{fontWeight:400,fontSize:16},
    characterStyleOverrides:[0,1,1,1],styleOverrideTable:{1:{fontWeight:700}}}
  const [row]=inspection({document},'plugin').typography
  assert.deepEqual(row.styleRuns.map(run=>[run.text,run.fontSize,run.fontWeight]),[['甲',16,400],['🌿乙',16,700]])
  document.characterStyleOverrides=[0,1]
  assert.equal(inspection({document},'plugin').typography[0].styleRuns,undefined)
})

test('分批导出不截断，补导只请求缺失资源，增量复用并保留旧快照',async t=>{
  const {service,calls,bridge,document}=await setup(t,43)
  bridge.fail.add('4:21')
  const job=service.start({rows:[{url}]},signal)
  assert.throws(()=>service.start({rows:[{url}]},signal),{code:'BUSY'})
  const first=await job.done
  assert.equal(first.status,'partial')
  assert.deepEqual(calls.filter(call=>call.parts).map(call=>call.parts.length),[12,12,12,7])
  assert.equal(first.rows[0].item.missing,1)
  const saved=await readFile(first.path,'utf8')
  calls.length=0
  bridge.fail.clear()
  const repaired=await service.start({base:first.id,strategy:'retry'},signal).done
  assert.equal(repaired.status,'done')
  assert.deepEqual(calls.filter(call=>call.parts).flatMap(call=>call.parts.map(partKey)),['svg/4:21'])
  assert.equal(calls.some(call=>call.action==='capture'),false)
  assert.equal(repaired.rows[0].item.icons,43)
  assert.equal(await readFile(first.path,'utf8'),saved)
  calls.length=0
  const unchanged=await service.start({base:repaired.id,strategy:'incremental'},signal).done
  assert.equal(unchanged.rows[0].reused,true)
  assert.deepEqual(calls.map(call=>call.action),['inspect'])
  document.itemSpacing=16
  const changed=await service.start({base:unchanged.id,strategy:'incremental'},signal).done
  assert.notEqual(changed.rows[0].item.directory,repaired.rows[0].item.directory)
  assert.equal(service.versions({id:changed.id,position:1}).length,2)
})

test('完整快照被改写或删除后只重取损坏文件，不复用非原始内容',async t=>{
  const {service,calls,root}=await setup(t,3)
  const first=await service.start({rows:[{url}]},signal).done
  const item=first.rows[0].item
  const [one,two]=item.exports.icons
  await writeFile(join(item.directory,one.file),'<svg>edited</svg>')
  await rm(join(item.directory,two.file))
  await assert.rejects(readSnapshot(root,item,one.file,signal),{code:'MISSING'})
  calls.length=0
  const repaired=await service.start({base:first.id,strategy:'retry'},signal).done
  assert.equal(repaired.status,'done')
  assert.equal(repaired.rows[0].item.icons,3)
  assert.deepEqual(calls.filter(call=>call.parts).flatMap(call=>call.parts.map(partKey)),['svg/4:0','svg/4:1'])
  assert.equal(calls.some(call=>call.action==='capture'),false)
})

test('仅导出勾选的素材，图层更新后拒绝过期选择',async t=>{
  const {service,document,root}=await setup(t)
  const row={url,parts:['svg/4:0'],fingerprint:fingerprint({document})}
  const first=await service.start({rows:[row],formats:['assets']},signal).done
  const item=first.rows[0].item
  assert.equal(item.icons,1)
  assert.equal(item.framePath,null)
  document.name='After'
  const stale=await service.start({rows:[row],formats:['assets']},signal).done
  assert.equal(stale.rows[0].code,'CHANGED')
  await assert.rejects(readSnapshot(root,item,'../batch.json',signal),{code:'MISSING'})
  await symlink(first.path,join(item.directory,'resources.json'))
  await assert.rejects(readSnapshot(root,item,'resources.json',signal),{code:'MISSING'})
})

test('取消、恢复和重试都不自动重放成功项，断开后不回退到网页',async t=>{
  const {service,storage,bridge,root}=await setup(t)
  const rows=[{url},{url:url.replace('3-4','5-1')}]
  const job=service.start({rows},signal)
  const restored=createBatches({storage,root,bridge})
  assert.equal(restored.read(job.batch.id).status,'interrupted')
  service.cancel(job.batch.id)
  assert.equal((await job.done).status,'cancelled')
  const batch=await service.start({rows},signal).done
  assert.equal(batch.rows[1].code,'NODE')
  bridge.connected=()=>false
  const result=await service.start({base:batch.id,strategy:'retry'},signal).done
  assert.equal(result.rows[0].reused,true)
  assert.equal(result.rows[1].code,'BRIDGE')
})

test('比较同一节点的新增、移除和样式属性，拒绝跨分支与混用来源',()=>{
  const source={url,mode:'plugin'}
  const before={source,document:tree()}
  const after={source:{...source,url:url+'&version-id=4'},document:tree()}
  after.document.children[0].id='4:2'
  after.document.children[1].opacity=0
  const changes=compareDesign(before,after)
  assert.deepEqual(changes.map(item=>item.type),['removed','changed','added'])
  assert.equal(changes[1].fields[0].after,0)
  assert.throws(()=>compareDesign(before,{...after,source:{url,mode:'web'}}),{code:'COMPARE'})
  assert.throws(()=>compareDesign(before,{...after,source:{...source,url:url.replace('Demo','Branch')}}),{code:'COMPARE'})
})

test('只读网页重取资源后按内容复用，不能静默假装完成图标导出',async t=>{
  const {service,bridge,web}=await setup(t)
  bridge.connected=()=>false
  let reads=0
  web.capture=async()=>{reads++;return {document:tree(),icons:[],assets:[],frame:image,preview}}
  const first=await service.start({rows:[{url}]},signal).done
  const second=await service.start({base:first.id,strategy:'incremental'},signal).done
  assert.equal(second.rows[0].reused,true)
  assert.equal(reads,2)
  const invalid=await service.start({rows:[{url}],formats:['assets']},signal).done
  assert.equal(invalid.rows[0].code,'UNAVAILABLE')
  assert.equal(reads,2)
  bridge.connected=()=>true
  const repaired=await service.start({base:invalid.id,strategy:'retry'},signal).done
  assert.equal(repaired.rows[0].item.mode,'plugin')
  assert.equal(repaired.rows[0].item.icons,2)
  assert.equal(selection(first.rows[0].item.url).nodeId,'3:4')
})
