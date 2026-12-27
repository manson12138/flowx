import { messages } from './messages.js'

export class CaptureError extends Error {
  constructor(code) {
    super(messages[code])
    this.code = code
  }
}

export const formats = { json:'图层和资源 JSON', svg:'SVG 矢量图', png:'PNG 预览图', assets:'可用图标和切图' }
export const presets = {
  development:{ title:'开发还原', formats:Object.keys(formats), hint:'原始图层、样式、预览和切图' },
  media:{ title:'图标与切图', formats:['assets'], hint:'导出选中的独立 SVG 和 PNG 素材' },
  reference:{ title:'页面参考', formats:['png','svg'], hint:'整板 PNG 和 SVG' },
  custom:{ title:'自定义', formats:Object.keys(formats), hint:'按格式选择输出内容' },
}

export function identity(url) {
  const target = selection(url)
  return JSON.stringify([target.fileKey, target.version, target.nodeId])
}

export function partKey(part) {
  return part.format + '/' + part.nodeId
}

// 工作流与一键下载使用完整集合。显式选择为空时不创建任何文件。
export function exportFormats(input = Object.keys(formats)) {
  if (!Array.isArray(input) || !input.length || input.some(key => typeof key !== 'string' || !Object.hasOwn(formats, key))) {
    throw new CaptureError('FORMAT')
  }
  return [...new Set(input)]
}

const nodePattern = /^I?\d+:\d+(;I?\d+:\d+)*$/
const keyPattern = /^[\w-]{1,128}$/

// 页面和工作流只传设计身份，不转发原链接的分享参数，也不让外部输入决定请求主机。
export function design(link, required = false) {
  if (typeof link !== 'string' || link.length > 8192) throw new CaptureError('DESIGN')
  let input
  const markdown = link.trim().match(/^\[[^\]]*\]\((https:\/\/[^\s]+)\)$/i)
  try { input = new URL((markdown?.[1] ?? link.trim()).replace(/\\([.:?&=])/g, '$1').replace(/\\$/, '')) }
  catch { throw new CaptureError('DESIGN') }
  const [, kind, key, marker, branch] = input.pathname.split('/')
  const fileKey = marker === 'branch' ? branch : key
  if (!['https://www.figma.com', 'https://figma.com'].includes(input.origin) || input.username || input.password ||
      !['file', 'design'].includes(kind) || !keyPattern.test(key ?? '') || !keyPattern.test(fileKey ?? '')) {
    throw new CaptureError('DESIGN')
  }
  const nodeId = input.searchParams.get('node-id')?.replaceAll('-', ':')
  if ((required || nodeId !== undefined) && !nodePattern.test(nodeId ?? '')) throw new CaptureError('LINK')
  const version = input.searchParams.get('version-id') || undefined
  if (version && !keyPattern.test(version)) throw new CaptureError('DESIGN')
  const page = input.searchParams.get('page-id')?.replaceAll('-', ':')
  const slug = input.pathname.split('/')[marker === 'branch' ? 5 : 3]
  const base = 'https://www.figma.com/design/' + key + (marker === 'branch' ? '/branch/' + branch : '') +
    (slug ? '/' + slug : '')
  const url = new URL(base)
  if (nodeId) url.searchParams.set('node-id', nodeId.replaceAll(':', '-'))
  if (page && nodePattern.test(page)) url.searchParams.set('page-id', page.replaceAll(':', '-'))
  if (version) url.searchParams.set('version-id', version)
  const embed = new URL(url.href)
  embed.hostname = 'embed.figma.com'
  embed.searchParams.set('embed-host', 'flowx')
  return { fileKey, nodeId, version, url: url.href, embed: embed.href }
}

export function selection(link) {
  return design(link, true)
}

export function nodeUrl(link, id, pageId) {
  const url = new URL(link)
  url.searchParams.set('node-id', id)
  if (pageId && nodePattern.test(pageId)) url.searchParams.set('page-id', pageId)
  return selection(url.href).url
}
