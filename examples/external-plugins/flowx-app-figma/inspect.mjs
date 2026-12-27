import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { CaptureError, partKey, selection } from './client.modules/design.js'
import { resources } from './snapshot.mjs'

// 优先使用设计师的导出设置。小型矢量只作为候选，避免把同一图标内部的路径重复列出。
export function candidates(document) {
  const result = []
  function visit(layer, nested) {
    if (layer.visible === false) return
    const box = layer.absoluteBoundingBox
    const formats = (layer.exportSettings ?? []).map(option => option.format)
    const image = layer.fills?.some(fill => fill.type === 'IMAGE' && fill.visible !== false)
    const small = box && Math.max(box.width, box.height) <= 96
    const vector = ['VECTOR','BOOLEAN_OPERATION'].includes(layer.type) || /icon|图标/i.test(layer.name)
    const svg = formats.includes('SVG') || (!nested && small && vector && !image)
    function add(format) {
      result.push({ format, nodeId:layer.id, name:layer.name, width:box?.width, height:box?.height })
    }
    if (svg) add('svg')
    if (image || formats.includes('PNG')) add('png')
    for (const child of layer.children ?? []) visit(child, nested || svg)
  }
  visit(document, false)
  return result
}

// 仅以可读取的设计数据判定变更，不受预览、下载时间和对象键插入顺序影响。
export function fingerprint(data) {
  const { document, components, componentSets, styles, variables } = data
  const canonical = JSON.stringify({ document, components, componentSets, styles, variables }, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  return createHash('sha256').update(canonical).digest('hex')
}

export function inspection(data, mode) {
  const { document, components, componentSets, styles, variables } = data
  return { ...resources(document), components, componentSets, styles, variables, mode,
    fingerprint:fingerprint(data), parts:mode === 'plugin' ? candidates(document) : [], warnings:data.warnings ?? [] }
}

// 每次只传一小组 SVG / 位图。超大资源超过单次回环上限时由上层保留失败原因。
export async function renderMedia(bridge, target, parts, signal, progress) {
  const rendered = new Map()
  for (let offset = 0; offset < parts.length; offset += 12) {
    signal.throwIfAborted()
    const chunk = parts.slice(offset,offset+12)
    const data = await bridge.run(target, 'media', signal, [], chunk)
    for (const part of chunk) {
      const list = part.format === 'svg' ? data.icons : data.assets
      const value = list?.find(row => row.nodeId === part.nodeId)?.[part.format]
      rendered.set(partKey(part), value ?? null)
    }
    progress?.(Math.min(parts.length,offset+12),parts.length)
  }
  return rendered
}

function layers(document) {
  const map = new Map()
  function visit(node, parent, index) {
    const { children, ...attributes } = node
    map.set(node.id, { ...attributes, parent, index })
    children?.forEach((child,i) => visit(child,node.id,i))
  }
  visit(document,null,0)
  return map
}

// 历史版本与当前版本允许相互比较，跨分支或 SVG 与原生树不对齐。
export function compareDesign(before, after) {
  const left = selection(before.source.url), right = selection(after.source.url)
  if (left.fileKey !== right.fileKey || left.nodeId !== right.nodeId || before.source.mode !== after.source.mode) {
    throw new CaptureError('COMPARE')
  }
  const a = layers(before.document), b = layers(after.document)
  const changes = []
  function compare(id, name, first, last) {
    const fields = []
    if (first && last) {
      for (const key of new Set([...Object.keys(first), ...Object.keys(last)])) {
        if (!isDeepStrictEqual(first[key],last[key])) {
          fields.push({ key, before:first[key], after:last[key] })
        }
      }
      if (!fields.length) return
    }
    changes.push({ id, name, type:!first ? 'added' : !last ? 'removed' : 'changed', fields })
  }
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    compare(key, b.get(key)?.name ?? a.get(key)?.name, a.get(key), b.get(key))
  }
  const shared = ({ components, componentSets, styles, variables }) => ({ components, componentSets, styles, variables })
  compare('resources','样式、组件和变量',shared(before),shared(after))
  return changes
}
