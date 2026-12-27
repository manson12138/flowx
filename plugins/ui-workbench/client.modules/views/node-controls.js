import { dropdown } from '@flowx/client-modules/dropdown'
import { h } from '@flowx/client-modules/ui'
import { nodeMoves } from '../canvas/layout.js'
import { edgeFrom, nodeDisplayTitle, nodeOutputs, validateNewEdge } from '../model/graph.js'

function outputRow(state, node, { edgePort, label }) {
  const edge = edgeFrom(state, node.id, edgePort)
  const name = label ? label + '出口' : '出口'
  const choices = state.draft.nodes
    .filter(to => !validateNewEdge(state, node.id, to, edgePort))
    .map(to => [to.id, nodeDisplayTitle(state, to) + ' · ' + to.id])
  const action = edge ? '改接' : '连接'
  const connect = h('button', {
    type: 'button', class: 'fx-btn fx-btn-sm', 'data-action': 'connect-node', 'data-from-port': edgePort,
    'aria-label': action + name, text: action, disabled: true,
  })
  const target = dropdown({
    label: name + '目标节点', value: edge?.to ?? '',
    options: edge ? choices : [['', choices.length ? '选择已有节点' : '暂无可连接节点', true], ...choices],
    onChange: value => { connect.disabled = !value || value === edge?.to },
  })
  return h('div', { class: 'fx-field', 'data-output': edgePort ?? 'out' },
    h('div', { class: 'fx-field-label' }, name,
      edge && h('button', {
        type: 'button', class: 'fx-mini', text: '查看连线', 'aria-label': '查看连线 · ' + name,
        'data-action': 'inspect-edge', 'data-id': edge.id,
      })),
    h('div', { class: 'fx-field-row' }, target, connect))
}

export function nodeControls(state, node) {
  const panel = h('details', { class: 'fx-node-controls' }, h('summary', {}, '连线与位置'))
  // Build the target lists only when needed, especially on large workflows.
  panel.ontoggle = () => {
    if (!panel.open || panel.children.length > 1) return
    panel.append(...nodeOutputs(node.type).map(output => outputRow(state, node, output)),
      h('div', { class: 'fx-field-row' }, '移动节点',
        Object.entries(nodeMoves).map(([key, { name, symbol }]) => h('button', {
          type: 'button', class: 'fx-icon-btn', 'data-action': 'move-node', 'data-direction': key,
          text: symbol, 'aria-label': '向' + name + '移动节点',
        }))))
  }
  return panel
}
