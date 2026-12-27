import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { CaptureError, exportFormats } from './client.modules/design.js'

const textFields = ['text', 'characters', 'fontFamily', 'fontStyle', 'fontSize', 'fontWeight', 'lineHeight',
  'letterSpacing', 'textAlignHorizontal', 'textAlignVertical', 'textAutoResize', 'textTruncation', 'maxLines',
  'styleRuns', 'textStyleId', 'lineHeightPx', 'lineHeightPercent', 'lineHeightUnit', 'fontPostScriptName',
  'paragraphSpacing', 'paragraphIndent', 'textCase', 'textDecoration', 'italic']
const layoutFields = ['x', 'y', 'width', 'height', 'absoluteBoundingBox', 'rotation', 'cornerRadius',
  'layoutMode', 'layoutDirection', 'layoutWrap', 'layoutPositioning', 'primaryAxisSizing', 'counterAxisSizing',
  'primaryAxisAlign', 'counterAxisAlign', 'layoutGrow', 'layoutAlignSelf', 'itemSpacing', 'counterAxisSpacing',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
  'horizontalConstraint', 'verticalConstraint', 'measuredGaps', 'primaryAxisSizingMode', 'counterAxisSizingMode',
  'primaryAxisAlignItems', 'counterAxisAlignItems', 'layoutSizingHorizontal', 'layoutSizingVertical',
  'rectangleCornerRadii', 'clipsContent', 'absoluteRenderBounds', 'relativeTransform', 'size']
const paintFields = ['fills', 'strokes', 'effects', 'opacity', 'strokeWeight', 'fillStyleId', 'strokeStyleId']

function pick(layer, fields) {
  return Object.fromEntries(fields.filter(key => layer[key] != null).map(key => [key, layer[key]]))
}

// 只在字符与覆盖索引能逐项对应时合并连续片段，保留原表供核对。
function styleRuns(layer) {
  if (layer.styleRuns) return layer.styleRuns
  const {characters,characterStyleOverrides:ids,styleOverrideTable:styles}=layer
  if (typeof characters!=='string'||!Array.isArray(ids)||!ids.length||!styles) return
  const letters=Array.from(characters)
  if (letters.length!==ids.length && characters.length!==ids.length) return
  const result=[]
  let offset=0
  for (const letter of letters) {
    const size=letters.length===ids.length?1:letter.length
    const id=ids[offset]
    if (size===2&&ids[offset+1]!==id) return
    if (id!==0&&!Object.hasOwn(styles,id)) return
    const last=result.at(-1)
    if (last&&last.id===id) last.text+=letter
    else result.push({id,text:letter,...pick({...layer.style,...styles[id]},
      ['fontFamily','fontSize','fontWeight','fontStyle','lineHeightPx','letterSpacing','textDecoration','fills'])})
    offset+=size
  }
  return result
}

// 按图层保留原始值、混排文字及变量引用。不把相同色值合成设计令牌。
export function resources(document) {
  const typography = [], paints = [], layout = [], bindings = []
  let layers = 0
  function visit(layer, parentId) {
    const ref = { nodeId: layer.id, name: layer.name, type: layer.type, parentId, visible: layer.visible }
    layers++
    if (layer.type === 'TEXT' || layer.text != null || layer.fontSize != null) {
      typography.push({ ...ref, ...pick(layer.style ?? {}, textFields), ...pick(layer, textFields),
        styleRuns:styleRuns(layer), characterStyleOverrides: layer.characterStyleOverrides, styleOverrideTable: layer.styleOverrideTable })
    }
    if (layer.fills?.length || layer.strokes?.length || layer.effects?.length ||
        layer.fillStyleId || layer.strokeStyleId || (layer.opacity != null && layer.opacity !== 1)) {
      paints.push({ ...ref, ...pick(layer, paintFields) })
    }
    layout.push({ ...ref, ...pick(layer, layoutFields), layoutAlign: layer.layoutAlign, constraints: layer.constraints })
    if (layer.styles || layer.componentId || layer.componentProperties || layer.componentPropertyDefinitions ||
        layer.boundVariables || layer.variableModes || layer.explicitVariableModes || layer.type?.startsWith('COMPONENT')) {
      bindings.push({ ...ref, ...pick(layer, ['styles', 'componentId', 'boundVariables', 'variableModes',
        'componentProperties', 'componentPropertyDefinitions', 'componentPropertyReferences', 'explicitVariableModes',
        'variantProperties', 'overrides']) })
    }
    for (const child of layer.children ?? []) visit(child, layer.id)
  }
  visit(document)
  return { layers, typography, paints, layout, bindings }
}

function png(value) {
  if (typeof value !== 'string') return null
  const bytes = Buffer.from(value, 'base64')
  return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? bytes : null
}

function svg(value) {
  return typeof value === 'string' && /<svg[\s>]/.test(value.slice(0, 4096)) ? value : null
}

// 每个候选都占一个序号。缺少渲染结果时在清单中保留 null，磁盘错误则终止整次写入。
async function writeMedia(list, folder, write) {
  const icons = folder === 'icons'
  const result = []
  for (const item of list) {
    const number = String(result.length + 1).padStart(2, '0')
    const name = icons ? 'icons/icon-' + number + '.svg' : 'assets/image-' + number + '.png'
    const file = await write(name, icons ? svg(item.svg) : png(item.png))
    result.push({ nodeId: item.nodeId, name: item.name, file, width:item.width, height:item.height })
  }
  return result
}

export async function verifyDirectory(path) {
  const info = await lstat(path)
  if (!info.isDirectory()) throw new CaptureError('SAVE')
}

// 快照完成后一次发布，再原子替换本插件的 latest.json。
export async function saveSnapshot(root, { data, source }, signal, batch) {
  if (!data?.document || !Array.isArray(data.icons)) throw new CaptureError('EXPORT')
  const requested = exportFormats(source.formats)
  const json = requested.includes('json')
  const preview = requested.includes('png') ? png(data.preview) : null
  const vector = svg(data.frame)
  const frame = requested.includes('svg') ? vector : null
  if (!preview && !vector && source.mode === 'web') throw new CaptureError('EXPORT')
  // 网页导出的 SVG 可内嵌位图。只保存其中的 PNG 字节，永远不访问外部 URL。
  const media = requested.includes('assets')
  const candidates = media ? data.icons : []
  const assets = media ? [...(data.assets ?? [])] : []
  if (media && vector && source.mode==='web') {
    const saved = new Set(assets.map(item => item.png))
    for (const [, image] of vector.matchAll(/<image\b[^>]*?\bhref=["']data:image\/png;base64,([A-Za-z0-9+/=]+)["']/gi)) {
      if (!saved.has(image)) {
        saved.add(image)
        assets.push({ nodeId: data.document.id, name: 'SVG · PNG', png: image })
      }
    }
  }
  const capturedAt = new Date().toISOString()
  const id = batch ? String(batch.position).padStart(2,'0') + '-frame' : capturedAt.replace(/[:.]/g, '-') + '-' + randomUUID()
  const ids = source.nodeIds ?? [source.nodeId]
  const digest = createHash('sha256').update(JSON.stringify([source.fileKey, ids, source.version])).digest('hex')
  const group = join(root, batch?.id ?? digest)
  const stage = join(group, '.' + id)
  const directory = join(group, id)
  const pointer = join(group, '.' + id + '.json')
  const hashes={}
  async function write(name, value) {
    signal.throwIfAborted()
    if (value === null) return null
    await writeFile(join(stage, name), value, { flag: 'wx', mode: 0o600, signal })
    hashes[name]=createHash('sha256').update(value).digest('hex')
    return name
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  await verifyDirectory(root)
  await mkdir(group, { recursive: true, mode: 0o700 })
  await verifyDirectory(group)
  await mkdir(stage, { mode: 0o700 })
  try {
    if (candidates.length) await mkdir(join(stage, 'icons'))
    if (assets.length) await mkdir(join(stage, 'assets'))
    const exports = {
      preview: await write('preview.png', preview),
      frame: await write('frame.svg', frame),
      icons: await writeMedia(candidates, 'icons', write),
      assets: await writeMedia(assets, 'assets', write),
    }
    const icons = exports.icons.filter(icon => icon.file).length
    const images = exports.assets.filter(asset => asset.file).length
    if (!json && !preview && !frame && !icons && !images) throw new CaptureError('EMPTY')
    const warnings = new Set(json || media ? data.warnings ?? [] : [])
    if (requested.includes('png') && !preview) warnings.add('未下载整板 PNG。')
    if (requested.includes('svg') && !frame) warnings.add('未下载整板 SVG。')
    if (icons < exports.icons.length) warnings.add((exports.icons.length - icons) + ' 个候选图标缺少 SVG。')
    if (images < exports.assets.length) warnings.add((exports.assets.length - images) + ' 张切图未保存。')
    const meta = {
      source: { ...source, fileName: data.fileName, lastModified: data.lastModified, capturedAt },
      exports, warnings: [...warnings], components: data.components, componentSets: data.componentSets, styles: data.styles,
      variables:data.variables,
    }
    const index = resources(data.document)
    if (json) await write('frame.json', JSON.stringify({ ...meta, document: data.document }, null, 2))
    if (json) await write('resources.json', JSON.stringify({ ...meta, ...index }, null, 2))
    const latest = { capturedAt, frame: id + '/frame.json', resources: id + '/resources.json',
      preview: preview ? id + '/preview.png' : null, svg: frame ? id + '/frame.svg' : null }
    if (json && !batch) await writeFile(pointer, JSON.stringify(latest, null, 2), { flag: 'wx', mode: 0o600, signal })
    signal.throwIfAborted()
    await rename(stage, directory)
    try {
      if (json && !batch) await rename(pointer, join(group, 'latest.json'))
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
    return {
      id, name: data.document.name || 'Figma 选区', capturedAt, mode: source.mode,
      ...(source.url ? { url: source.url } : {}),
      directory, exports, hashes, fingerprint:source.fingerprint, formats:requested, framePath: json ? join(directory, 'frame.json') : null,
      resourcesPath: json ? join(directory, 'resources.json') : null,
      preview: Boolean(preview), svg: Boolean(frame), layers: index.layers, texts: index.typography.length,
      icons, iconTotal: exports.icons.length, images, imageTotal: exports.assets.length, warnings: meta.warnings,
      missing:(requested.includes('png') && !preview ? 1 : 0) + (requested.includes('svg') && !frame ? 1 : 0) +
        exports.icons.length - icons + exports.assets.length - images,
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
    if (!batch) await rm(pointer, { force: true })
  }
}

// 只允许通过主机索引读取已发布的快照。拒绝中间目录替换、符号链接及特殊设备。
export async function readSnapshot(root, item, file, signal) {
  const directory = item?.directory
  if (!directory || dirname(dirname(directory)) !== root || typeof file !== 'string' ||
      !/^(?:frame\.json|resources\.json|preview\.png|frame\.svg|icons\/icon-\d+\.svg|assets\/image-\d+\.png)$/.test(file)) {
    throw new CaptureError('MISSING')
  }
  try {
    for (const path of new Set([root, dirname(directory), directory, dirname(join(directory, file))])) await verifyDirectory(path)
    const handle = await open(join(directory, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 256 * 1024 * 1024) throw new CaptureError('MISSING')
      const bytes = await handle.readFile({ signal })
      if (!item.hashes?.[file] || createHash('sha256').update(bytes).digest('hex')!==item.hashes[file]) {
        throw new CaptureError('MISSING')
      }
      if (file.endsWith('.json')) return JSON.parse(bytes.toString())
      const value = file.endsWith('.svg') ? svg(bytes.toString()) : bytes.toString('base64')
      if (!value) throw new CaptureError('MISSING')
      return value
    } finally { await handle.close() }
  } catch { signal.throwIfAborted(); throw new CaptureError('MISSING') }
}
