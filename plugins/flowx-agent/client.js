import { createElement as h, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { api, PreviewContext } from './client.modules/ui.js'
import { AgentSettings } from './client.modules/settings.js'
import { mountIssueTasks } from './client.modules/tasks.js'
import { Agent } from './client.modules/agent.js'
import { css } from './client.modules/style.js'

export const inject = ['slots', 'shell']

export function apply(ctx) {
  const state = { drafts: new Map() }
  const subscribe = listener => ctx.on('modules-changed', listener)
  function MediaProvider({ children }) {
    const preview = useSyncExternalStore(subscribe, () => ctx.get('mediaPreview'))
    return h(PreviewContext.Provider, { value: preview }, children)
  }
  const festivals = {
    subscribe: listener => ctx.on('festivals/change', listener),
    snapshot: () => ctx.get('festivals')?.current(),
  }
  ctx.provide('agent.openStep', async step => {
    const target = await api('/tasks/step', step)
    if (ctx.shell.activeView() === 'main') ctx.shell.navigate('agent', target)
  })
  ctx.provide('agent.issueTasks', (node, issue) => mountIssueTasks(node, issue, ctx.shell))
  ctx.shell.registerSettings('agent', 'Agent 设置', 'M4 5h16v14H4zM8 9l3 3-3 3m5 0h3', () => {
    const node = document.createElement('div')
    node.style.width = '100%'
    const root = createRoot(node)
    root.render(h(AgentSettings, { shell: ctx.shell, css, FilePicker: ctx.get('filePicker') }))
    return { node, dispose: () => root.unmount() }
  })
  ctx.shell.registerPage({
    id: 'agent', label: 'Agent', order: -1, sidebar: true, cache: 'pinned',
  }, ({ sidebar }) => {
    const node = document.createElement('div')
    node.className = 'fx-agent'
    const root = createRoot(node)
    function activate({ target, signal }) {
      if (target?.project || target?.chat) {
        state.selection = { project: target.project, chat: target.chat, turn: target.turn, section: 'project' }
      }
      root.render(h(MediaProvider, null, h(Agent, { sidebar, shell: ctx.shell, state, css, festivals, visit: signal,
        FilePicker: ctx.get('filePicker'), cardView: kind => ctx.get('agent.card.' + kind) })))
    }
    return { node, activate, dispose: () => root.unmount() }
  })
}
