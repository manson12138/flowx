import { createElement as h, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { api, button, icon, Menu } from './ui.js'
import { Sidebar, Dialog, scrollTitle } from './projects.js'
import { Queue } from './tasks.js'
import { Messages } from './messages.js'
import { Request } from './request.js'
import { Composer } from './composer.js'
import { uploadFiles } from './files.js'

const empty = { projects: [], providers: [], chats: [], channels: [], sources: [] }

function merge(history, change, live = false) {
  if (!change || history?.id !== change.turn.chat || !history.turns.some(t => t.id === change.turn.id)) return history
  return { ...history, requests: change.requests,
    turns: history.turns.map(t => t.id === change.turn.id ? { ...t, ...change.turn, live } : t) }
}

function mergeWorkflow(history, messages) {
  if (!messages?.length) return history
  const rows = new Map(history.workflowMessages?.map(m => [m.id, m]))
  for (const message of messages) rows.set(message.id, message)
  return { ...history, workflowMessages: [...rows.values()] }
}

// The stream belongs to the page. Changing chats replaces only the pending
// history request, keeping the project list and reconnect timer alive.
function useChatStream(id, refresh, fail, visit) {
  const [history, setHistory] = useState(null)
  const [revision, reload] = useReducer(n => n + 1, 0)
  const [offline, disconnect] = useState(false)
  const pending = useRef()
  const snapshot = useEffectEvent(async () => {
    if (!id || visit.aborted) return
    const request = pending.current = { id, workflowMessages: [] }
    try {
      const result = await api('/chats/' + id)
      if (!visit.aborted && pending.current === request) setHistory(mergeWorkflow(merge({ ...result, id }, request.latest), request.workflowMessages))
    } catch (e) {
      if (!visit.aborted && pending.current === request) fail(e.message)
    } finally {
      if (pending.current === request) pending.current = null
    }
  })
  const sync = useEffectEvent(event => {
    refresh()
    if (!event || event.type === 'hello' || JSON.parse(event.data).started === id) snapshot()
  })
  const update = useEffectEvent(event => {
    const change = JSON.parse(event.data)
    if (change.turn.chat !== id) return
    // A full turn can arrive while the HTTP history is still downloading.
    if (pending.current?.id === id) pending.current.latest = change
    setHistory(old => merge(old, change, true))
  })
  const workflow = useEffectEvent(event => {
    const message = JSON.parse(event.data)
    if (message.chat !== id) return
    if (pending.current?.id === id) pending.current.workflowMessages.push(message)
    setHistory(old => old?.id === id ? mergeWorkflow(old, [message]) : old)
  })
  useEffect(() => {
    if (visit.aborted) return
    snapshot()
    return () => { pending.current = null }
  }, [id, visit, revision])
  useEffect(() => {
    if (visit.aborted) return
    refresh()
    if (!window.EventSource) return
    const events = new window.EventSource('/api/agent/events')
    events.addEventListener('hello', event => { disconnect(false); sync(event) })
    events.addEventListener('refresh', sync)
    events.addEventListener('turn', update)
    events.addEventListener('workflow-message', workflow)
    events.onerror = () => disconnect(true)
    const stop = () => events.close()
    visit.addEventListener('abort', stop, { once: true })
    return () => {
      visit.removeEventListener('abort', stop)
      if (!visit.aborted) stop()
    }
  }, [visit])
  useEffect(() => {
    if (visit.aborted || (window.EventSource && !offline)) return
    const timer = setInterval(sync, 2500)
    const stop = () => clearInterval(timer)
    visit.addEventListener('abort', stop, { once: true })
    return () => { visit.removeEventListener('abort', stop); stop() }
  }, [offline, visit])
  return { history, offline, reload }
}

export function Agent({ sidebar, shell, state, css, festivals, desktop, FilePicker, cardView, visit }) {
  const festival = useSyncExternalStore(festivals.subscribe, festivals.snapshot)
  const [data, setData] = useState(empty)
  const selection = state.selection || {}
  const [models, setModels] = useState([])
  const [modelError, setModelError] = useState('')
  const [retry, setRetry] = useState(0)
  const [dialog, open] = useState(null)
  const [busy, wait] = useState(false)
  const [branching, setBranching] = useState(null)
  const [upload, setUpload] = useState(null)
  const [error, fail] = useState('')
  const [, edit] = useState(0)
  const input = useRef(null)
  const main = useRef(null)
  const version = useRef(0)
  const chat = data.chats.find(c => c.id === selection.chat) ?? data.channels.find(c => c.id === selection.chat)
  const disconnected = chat?.connected === false
  const channelId = chat?.channel && chat.id
  const project = chat?.project === '' ? { id: '', name: '未绑定项目', bindings: {} }
    : data.projects.find(p => p.id === (chat?.project || selection.project)) ?? data.projects[0]
  const provider = chat ? data.providers.find(p => p.id === chat.provider) :
    data.providers.find(p => p.id === selection.provider) ?? data.providers[0]
  const modelProject = !channelId && provider?.projectSessions && project?.id
  const key = chat?.id || project?.id
  // Only model preferences carry over. A chat snapshot must never refill sent content.
  const draft = state.drafts.get(key) ?? { model: chat?.model, effort: chat?.effort }
  // Even a second file can resize the composer when WebKit adds a scrollbar.
  const attachmentCount = (draft.images?.length || 0) + (draft.files?.length || 0)
  const selectedMode = chat?.channel ? chat.mode : draft.mode ?? chat?.mode ?? provider?.defaultChatMode
  // A provider may withdraw a mode. Never replace an existing choice with broader permissions.
  const mode = provider && (provider.modes.find(m => m.id === selectedMode)
    ?? (selectedMode ? { name: '选择权限' } : provider.modes[0]))
  const { history, offline, reload } = useChatStream(chat?.id, refresh, fail, visit)
  const turns = chat && history?.id === chat.id ? history.turns : []
  const latest = turns.at(-1)
  const running = ['queued', 'running'].includes(latest?.status)
  const steerable = running && latest.steerable
  const queue = selection.section === 'queue'
  // An async question may outlive its turn. Keep the form (including edits) until the next message.
  const last = latest?.status === 'completed' && !latest.task &&
    latest.items.findLast(i => i.type === 'message' || i.type === 'user')
  const question = running ? history.requests.find(r => r.async) : last?.questions?.length
    ? { async: true, title: '需要你的回答', itemId: last.id, questions: last.questions } : null
  const pending = running ? history.requests[0] : question

  function change(fields) {
    const current = state.drafts.get(key) ?? { model: chat?.model, effort: chat?.effort }
    const patch = typeof fields === 'function' ? fields(current) : fields
    state.drafts.set(key, { ...current, ...patch })
    edit(n => n + 1)
  }
  function select(id, entry, agent = provider?.id, section = 'project') {
    state.selection = { section, project: id, chat: entry?.id, turn: entry?.turn, provider: entry?.provider || agent }
    edit(n => n + 1)
    fail('')
    if (main.current?.isConnected) {
      shell.closeSidebar()
      input.current?.focus()
    }
  }
  async function refresh() {
    const rev = ++version.current
    try {
      const result = await api()
      if (rev === version.current) setData(result)
    } catch (e) { if (rev === version.current) fail(e.message) }
  }
  async function updateChat(chat, action, fields) {
    try {
      await api('/chats/' + encodeURIComponent(chat.id) + '/' + action, fields)
      await refresh()
    } catch (e) { fail(e.message) }
  }
  async function changeChannelMode({ mode, confirmed }) {
    if (busy || mode === chat.mode) return
    wait(true)
    fail('')
    try {
      await api('/chats/' + encodeURIComponent(chat.id) + '/mode', { mode, previous: chat.mode, confirmed })
    } catch (e) { fail(e.message) }
    finally { await refresh(); wait(false) }
  }

  useEffect(() => {
    let live = true
    setModels([])
    setModelError('')
    const query = channelId ? '?channel=' + encodeURIComponent(channelId)
      : modelProject ? '?project=' + encodeURIComponent(modelProject) : ''
    if (provider && !queue && !disconnected) api('/models/' + provider.id + query).then(result => {
      if (!live) return
      setModels(result)
      if (!result.length) setModelError('没有可用模型')
    }).catch(e => { if (live) setModelError(e.message) })
    return () => { live = false }
  }, [provider?.id, retry, queue, disconnected, channelId, modelProject])

  async function submit(payload, question) {
    if (busy) return
    if (!steerable && !mode?.id) return fail('请在输入框下方重新选择权限模式')
    const initial = state.selection
    const controller = payload.files?.some(ref => !ref.path) ? new AbortController() : null
    wait(true)
    fail('')
    try {
      if (controller) setUpload({ key, controller })
      const files = payload.files?.length ? await uploadFiles(payload.files, controller?.signal) : undefined
      if (controller) {
        if (controller.signal.aborted) return
        setUpload(null)
      }
      const result = steerable
        ? await api('/chats/' + chat.id + '/steer', { turn: latest.id, text: payload.text, answers: payload.answers,
          images: payload.images?.length ? payload.images : undefined, files, request: question?.id })
        : await api('/turns', { ...payload, files, project: project.id, chat: chat?.id, provider: provider.id, mode: mode.id,
          ...draft.confirmed && draft.mode === mode.id && { confirmed: true } })
      if (state.drafts.get(key) === draft) {
        if (steerable) {
          if (!question) change({ text: '', images: [], files: [] })
        } else if (question) change({ mode: undefined, confirmed: undefined })
        else state.drafts.delete(key)
      }
      if (steerable) return
      await refresh()
      if (state.selection === initial) select(project.id, { id: result.chat, provider: provider.id }, provider.id, initial?.section)
    } catch (e) {
      if (!controller?.signal.aborted) fail(e.message)
    } finally { setUpload(null); wait(false) }
  }

  const settings = project?.id && !project.self ? () => open({ type: 'project', project }) : null
  function suggest(text) {
    change({ text: text + (draft.text || '') })
    input.current?.focus()
  }
  async function editMessage(fields) {
    wait(true)
    try {
      await api('/chats/' + chat.id + '/edit-message', fields)
      reload()
      await refresh()
    } finally { wait(false) }
  }
  const canBranch = provider && history?.id === chat?.id && history?.canBranch && !chat.channel
  const branchDisabled = running || chat?.running || busy || !!branching
  const actions = useMemo(() => ({
    visit, fail, pending: branching, branchDisabled,
    branch: canBranch ? async turn => {
      if (branchDisabled) return
      const initial = state.selection
      fail('')
      setBranching(turn)
      try {
        const result = await api('/chats/' + encodeURIComponent(chat.id) + '/branch', { turn })
        await refresh()
        if (!visit.aborted && state.selection === initial) {
          select(result.project, { id: result.chat, provider: result.provider })
        }
      } catch (e) {
        if (!visit.aborted && state.selection === initial) fail(e.message)
      } finally { setBranching(null) }
    } : undefined,
  }), [visit, chat?.id, canBranch, branching, branchDisabled])
  const stop = () => api('/chats/' + chat.id + '/interrupt', { turn: turns.at(-1).id }).catch(e => fail(e.message))
  return h('div', { className: 'ag-main', ref: main },
    h('style', null, css),
    createPortal(h(Sidebar, { data, project, chatId: chat?.id, section: selection.section, select, shell, updateChat, visit,
      showQueue: () => select(project?.id, null, provider?.id, 'queue'), open: dialog => { shell.closeSidebar(); open(dialog) } }), sidebar),
    queue ? h(Queue, { data, shell, open: t => select(t.project, { id: t.chat, turn: t.turn }) }) :
    h('header', { className: 'ag-head fx-titlebar' },
      chat && scrollTitle(chat.title),
      h('div', { className: 'ag-spacer' }),
      offline && h('small', null, '正在重新连接…')),
    queue ? null : chat ? h(Messages, { key: 'history-' + chat.id, turns, pending, shell, cardView, actions, target: selection.turn && selection, tasks: data.tasks,
      editMessage: provider?.canEditMessages && !chat.channel && !chat.running && !busy ? editMessage : undefined,
      workflowMessages: history?.id === chat.id ? history.workflowMessages : undefined,
      attachmentCount, connected: chat.connected, restoreText: chat.connected && !draft.text && !attachmentCount ? text => {
        change({ text })
        input.current?.focus()
      } : undefined }) :
      h('div', { className: 'ag-empty' },
        h('span', { className: 'ag-avatar' },
          h('span', { className: 'ag-mascot', role: 'img', 'aria-label': (festival?.name ?? 'Flowx') + ' Agent' }),
          festival && h('button', { type: 'button', 'aria-label': '重播' + festival.name + '动画', onClick: festivals.replay })),
        project ? h('h1', null, project.self ? '想怎样改进 ' : '想在 ',
          h(Menu, { title: '切换项目', trigger: project.name, className: 'ag-title' },
            data.projects.map(p => button(p.name, () => select(p.id), undefined, { key: p.id })),
            button('添加项目', () => open({ type: 'add' }))), project.self ? '？' : ' 中做什么？')
        : data !== empty && button('添加项目', () => open({ type: 'add' }), undefined, { className: 'ag-primary' }),
        project && (project.self ? h('p', null, '你可以',
          button('创建工作流', () => suggest('帮我创建一个工作流，')), '、',
          button('创建插件', () => suggest('帮我创建一个插件，')), '，或排查并修复 flowx 自身的问题。')
          : h('p', null, '可以了解项目代码、实现新功能、修复问题或运行测试。'))),
    (error || modelError) && h('div', { className: 'ag-error', role: 'alert' }, error || modelError,
      !error && shell.pages().includes('apps') && button('前往 Apps', () => shell.navigate('apps')),
      error ? button('关闭提示', () => fail(''), icon('close')) : button('重试', () => setRetry(retry + 1))),
    data !== empty && !provider && !disconnected && h('div', { className: 'ag-error' }, '未找到可用的 Agent，请启用对应插件并重启 host。'),
    pending && !pending.async && h(Request, { key: pending.id, request: pending, chat: chat.id, fail }),
    question && h(Request, { key: latest.id + '/' + question.itemId, request: question, hidden: question !== pending,
      sending: busy || (running ? !steerable : !provider || disconnected),
      answer: answers => submit({ answers, model: chat.model, effort: chat.effort, after: latest.id }, question) }),
    !queue && disconnected && h('div', { className: 'ag-hint ag-channel ag-disconnected' }, icon('chat', 15),
      h('span', null, chat.channel + '已断开，仅可查看历史。'),
      shell.pages().includes('apps') && button('前往 Apps', () => shell.navigate('apps'))),
    !queue && project && !disconnected && h(Composer, { key, visit, project, projects: data.projects, desktop, FilePicker,
      upload: upload?.key === key ? upload?.controller : null,
      settings, select, open, draft, change, changeChannelMode, provider, models, mode,
      providers: data.providers, chooseProvider: id => { change({ model: null, mode: null, effort: null, confirmed: undefined }); select(project.id, null, id) },
      greeting: !chat && festival?.greeting,
      busy: busy || (chat?.running && !steerable) || (chat && history?.id !== chat.id),
      running, steerable, submit, stop, fail, chat, input, main }),
    dialog && h(Dialog, { dialog, close: () => open(null), data, update: refresh, select, shell, FilePicker,
      insert: text => change({ text: (draft.text ? draft.text + '\n' : '') + text }) }))
}
