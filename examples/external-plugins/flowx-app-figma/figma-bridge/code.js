// 仅在当前文档内读取节点。后台导出不切换页面、选区、视口或工具。
figma.showUI(__html__, { width: 320, height: 190, themeColors: true })

let channel
function report(value, requestChannel = channel) {
  figma.ui.postMessage({ ...value, channel:requestChannel })
}

async function render(node, format) {
  try {
    if (format === 'svg') return await node.exportAsync({ format: 'SVG_STRING', svgIdAttribute: true })
    return await node.exportAsync({ format: 'PNG', useAbsoluteBounds: true })
  } catch {
    return null
  }
}

// 只在本机配对成功后发送轻量选区。图层树和图片按需读取，不跟随鼠标反复渲染。
let connected = false, revision = 0, timer
function syncSelection() {
  if (!connected) return
  clearTimeout(timer)
  timer = setTimeout(() => {
    const page = figma.currentPage
    const nodes = page.selection.map(node => ({
      id:node.id, name:node.name, type:node.type, width:node.width, height:node.height,
    }))
    report({ type:'selection', revision:++revision, page:page.name, pageId:page.id, name:figma.root.name, total:nodes.length, nodes })
  }, 100)
}
figma.on('selectionchange', syncSelection)
figma.on('currentpagechange', syncSelection)

// 文件树保留编辑器原始格式。变量只解析当前子树实际引用的条目，库未开放时保留绑定 ID。
async function inspectNode(node) {
  const tree = await node.exportAsync({ format:'JSON_REST_V1' })
  if (!tree.document || tree.document.id !== node.id) throw new Error('NODE')
  const ids = new Set()
  function scan(value) {
    if (!value || typeof value !== 'object') return
    if (value.type === 'VARIABLE_ALIAS') ids.add(value.id)
    for (const key of Object.keys(value)) scan(value[key])
  }
  scan(tree.document)
  const variables = []
  for (const id of ids) {
    try {
      const variable = await figma.variables.getVariableByIdAsync(id)
      if (variable) variables.push({ id, name:variable.name, values:variable.valuesByMode })
    } catch { /* 外部库可能只允许查看引用。 */ }
  }
  return { document:tree.document, components:tree.components, componentSets:tree.componentSets,
    styles:tree.styles, variables, fileName:figma.root.name, icons:[], assets:[] }
}

// 分批渲染时再次确认素材仍在同一画板下。单个图层失效时保留该项的缺失状态。
async function renderParts(root, parts) {
  const icons = [], assets = []
  for (const part of parts) {
    let value = null
    try {
      const layer = await figma.getNodeByIdAsync(part.nodeId)
      let parent = layer
      while (parent && parent.id !== root.id) parent = parent.parent
      if (parent && layer && 'exportAsync' in layer) value = await render(layer, part.format)
    } catch { /* 其余素材可以继续导出。 */ }
    if (part.format === 'svg') icons.push({ nodeId:part.nodeId, svg:value })
    else assets.push({ nodeId:part.nodeId, png:value })
  }
  return { icons, assets }
}

figma.ui.onmessage = async message => {
  try {
    if (message.type === 'pair') {
      channel=message.channel
      connected=false
      const node = await figma.getNodeByIdAsync(message.nodeId)
      if (channel!==message.channel) return
      if (!node) throw new Error('NODE')
      // 开发插件可能没有文件标识访问权限，此时通过配对码、当前文件和节点联合确认。
      let fileKey = null
      try { fileKey = figma.fileKey || null } catch { fileKey = null }
      report({ type: 'verified', nodeId: node.id, fileKey })
      return
    }
    if (!channel || message.channel!==channel) return
    if (message.type === 'connected') {
      connected = true
      syncSelection()
      return
    }
    if (!connected) return
    const target = await figma.getNodeByIdAsync(message.nodeId)
    if (target && target.type === 'PAGE') return report({type:'result',id:message.id,error:'PAGE_LINK'},message.channel)
    if (!target || !('exportAsync' in target)) throw new Error('NODE')
    let result
    if (message.action === 'inspect') result = await inspectNode(target)
    else if (message.action === 'preview') {
      const scale = Math.min(1, 420 / Math.max(target.width, target.height, 1))
      const image = await target.exportAsync({ format:'PNG', useAbsoluteBounds:true, constraint:{ type:'SCALE', value:scale } })
      result = { image, name:target.name, width:target.width, height:target.height, nodeId:target.id }
    } else if (message.action === 'media') result = await renderParts(target, message.parts)
    else if (message.action === 'capture') {
      result = { assets:[], icons:[],
        preview:message.formats.includes('png') ? await render(target, 'png') : null,
        frame:message.formats.includes('svg') ? await render(target, 'svg') : null }
    } else throw new Error('NODE')
    report({ type:'result', id:message.id, result },message.channel)
  } catch (error) {
    report({ type:'result', id:message.id, error:error.message === 'NODE' ? 'NODE' : 'FAILED' },message.channel)
  }
}
