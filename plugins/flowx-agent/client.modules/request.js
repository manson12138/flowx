import { createElement as h, useState } from 'react'
import { api, button, icon, Menu } from './ui.js'

const kinds = {
  merge: ['check', '合并到本地分支'], command: ['terminal', '终端'], edit: ['new', '编辑文件'],
  network: ['web', '网络访问'], permissions: ['shield', '权限请求'],
}

function Questions({ request, busy, reply, hidden }) {
  const { questions, title } = request
  const [index, go] = useState(0)
  const [fields, set] = useState([])
  const [collapsed, collapse] = useState(false)
  const question = questions[index]
  const field = fields[index] || {}
  const answer = f => f?.choice ?? f?.text?.trim()
  const update = patch => set(old => {
    const next = old.slice()
    next[index] = { ...old[index], ...patch }
    return next
  })
  const last = index === questions.length - 1
  function advance(e) {
    e.preventDefault()
    if (busy || !answer(field)) return
    if (!last) return go(index + 1)
    reply(true, undefined, Object.fromEntries(questions.map((q, i) => [q.id, answer(fields[i])])))
  }
  return h('form', { className: 'ag-request ag-questions', hidden, 'aria-label': title, onSubmit: advance },
    h('header', null, icon('chat', 15), title,
      questions.length > 1 && h('span', null, (index + 1) + ' / ' + questions.length),
      h('div', { className: 'ag-spacer' }),
      button(collapsed ? '展开问题' : '收起问题', () => collapse(!collapsed), icon('down', 15), { 'aria-expanded': !collapsed })),
    !collapsed && h('div', { className: 'ag-question-body fx-scroll', key: question.id },
      h('strong', { 'aria-live': 'polite' }, question.text),
      question.options?.map((option, i) => {
        const selected = field.choice === option
        const description = question.descriptions?.[i]
        return h('button', { type: 'button', className: 'ag-choice', key: i, 'aria-pressed': selected,
          disabled: busy, onClick: () => update({ choice: selected ? undefined : option }) },
        h('span', { 'aria-hidden': true }, selected ? icon('check', 14) : i + 1),
        h('div', null, option, description && h('small', null, description)))
      }),
      h('input', { 'aria-label': question.text, type: question.secret ? 'password' : 'text', autoComplete: 'off',
        placeholder: question.options?.length ? '或自行输入答案' : '输入你的回答', maxLength: 8192, disabled: busy,
        value: field.choice ? '' : field.text || '', onChange: e => update({ text: e.target.value, choice: undefined }),
        onKeyDown: e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault() } })),
    !collapsed && h('footer', null,
      !request.async && button('跳过', () => reply(false), undefined, { disabled: busy }),
      h('div', { className: 'ag-spacer' }),
      index > 0 && button('上一题', () => go(index - 1), undefined, { disabled: busy }),
      h('button', { type: 'submit', className: 'ag-primary', disabled: busy || !answer(field) }, last ? '提交回答' : '下一题')))
}

export function Request({ request, chat, fail, answer, sending, hidden }) {
  const [busy, wait] = useState(false)
  const { questions, sessionHint, once, title, reason, summary, detail } = request
  const [details, show] = useState(false)
  const detailLabel = details ? '收起详情' : request.kind === 'merge' ? '查看差异' : '查看详情'
  const kind = kinds[request.kind]
  async function reply(accept, scope, answers = {}) {
    if (busy) return
    if (request.async) return answer(questions.map(q => q.text + ' ' + answers[q.id]).join('\n'))
    wait(true)
    try {
      await api('/chats/' + chat + '/reply', { request: request.id, accept, scope, answers })
    } catch (e) { fail(e.message); wait(false) }
  }
  if (questions?.length) return h(Questions, { request, busy: busy || sending, reply, hidden })
  const approve = () => reply(true, 'once')
  const session = () => reply(true, 'session')
  function actions() {
    const primary = { disabled: busy, className: 'ag-primary' }
    if (once === false) return sessionHint && button('允许这次对话', session, undefined, { ...primary, title: sessionHint })
    const allow = button(request.kind === 'merge' ? '确认合并' : '允许这次', approve, undefined, primary)
    if (!sessionHint) return allow
    return h('div', { className: 'ag-split' }, allow,
      h(Menu, { title: '审批选项', trigger: icon('down', 14), disabled: busy },
        button('允许这次', approve, undefined, { disabled: busy }),
        button('允许这次对话', session, h('div', null, '允许这次对话', h('small', null, sessionHint)), { disabled: busy })))
  }
  return h('section', { className: 'ag-request', 'aria-label': title },
    h('div', { className: 'ag-request-body' },
      kind && h('header', null, icon(kind[0], 16), kind[1]),
      h('strong', null, title),
      reason && h('div', { className: 'ag-reason' }, reason),
      summary && h('div', { className: 'ag-permissions' },
        request.kind !== 'network' && h('div', null, summary),
        button(detailLabel, () => show(!details),
          [detailLabel, icon(details ? 'down' : 'right', 13)], { 'aria-expanded': details })),
      detail && (!summary || details) && h('pre', null, detail)),
    h('footer', null, button('拒绝', () => reply(false), undefined, { disabled: busy, className: 'ag-deny' }), actions()))
}
