import { design, identity, nodeUrl } from './design.js'

// 每个插件实例只保留正在浏览的工作区。验证通过后才能取回，不把画面和页面令牌写入持久存储。
export function createWorkspace() {
  let current
  let writes=Promise.resolve()
  return {
    // 偏好保存跨面板串行，返回时先等待上一次用户选择写完。
    preferences(work){
      const result=writes.then(work)
      writes=result.catch(()=>{})
      return result
    },
    resume(revision) {
      if (!current || current.revision !== revision) current = { revision }
      return current
    },
    clear() { current = undefined },
  }
}

// 网页沿用原标签，编辑器预览没有网页令牌。令牌超时后只重新打开设计，不重复输入操作。
export function canvasRequest(view) {
  if (view?.layers) return
  if (view?.token) return { type:'refresh', token:view.token, resume:true }
  return view?.source ? { type:'open', url:view.source } : { type:'home' }
}

// 画板链接携带的 page-id 可确认此前误加的页面。只替换同文件、分支和版本的占位项。
export function mergePlan(previous, {urls, files=[], skipped=0}, pendingFile) {
  const pages = new Set(), targets = []
  for (const url of urls) {
    const target = design(url,true)
    targets.push(target)
    const page = new URL(target.url).searchParams.get('page-id')
    if (page && page.replaceAll('-',':')!==target.nodeId) pages.add(identity(nodeUrl(target.url,page)))
  }
  const pending = [...new Set([...previous.files,...files])].filter(url=>{
    const source=design(url)
    if (source.nodeId) return !pages.has(identity(url))
    return url!==pendingFile || !targets.some(target=>target.fileKey===source.fileKey&&target.version===source.version)
  })
  const rows = new Map()
  for (const row of [...previous.rows,...urls.map(url=>({url}))]) {
    const key = identity(row.url)
    if (!pages.has(key) && !pending.includes(row.url)) rows.set(key,row)
  }
  const invalid=previous.skipped-previous.files.length+Math.max(0,skipped-files.length)
  return {rows:[...rows.values()],files:pending,skipped:pending.length+invalid}
}
