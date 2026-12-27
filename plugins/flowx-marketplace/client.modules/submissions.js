const base = '/marketplace/submissions'
const labels = {
  submitting: '提交中', failed: '提交失败', checking: '自动检查中', review: '审核中', changes: '需要修改',
  conflict: '存在冲突', merged: '已合并，等待同步', published: '已上架', closed: '已关闭', draft: '草稿',
}
const sources = { dev: '开发目录', external: '外部目录', installed: '安装副本' }
const end = ['merged', 'published', 'closed']

export function submissionPanel({ h, apiRequest, signal, scrollContainer, readFileBase64, showMarket }) {
  const button = (text, onClick, primary = false) => h('button', {
    class: 'fx-btn' + (primary ? ' fx-btn-primary' : ''), type: 'button', text, onClick,
  })
  const link = (text, href) => h('a', { class: 'fx-btn', text, href, target: '_blank', rel: 'noopener noreferrer' })
  const actions = (...children) => h('div', { class: 'fx-plugin-actions' }, children)
  const message = h('div', { role: 'status', class: 'fx-post-message', 'aria-live': 'polite' })
  const content = h('div', {})
  const panel = h('section', { class: 'fx-post', hidden: true }, message, content)
  const account = h('span', {})
  const list = h('div', { class: 'fx-post-list' })
  const refresh = button('刷新', () => run(() => load(true), '正在同步 PR…'))
  const history = h('div', {}, actions(account, refresh), list)
  let data, editor, timer, login, pending, reading, stage, generation = 0
  const post = (action, body = {}, target = base) => apiRequest(target + '/' + action, {
    method: 'POST', body, signal, headers: { 'x-flowx-apps': '1' },
  })
  function notice(text, error = false) {
    message.textContent = text
    message.classList.toggle('error', error)
  }
  function run(task, text = '') {
    if (pending) return
    const revision = generation
    notice(text)
    const job = pending = Promise.resolve().then(task)
    content.setAttribute('aria-busy', 'true')
    job.then(result => {
      if (revision === generation) notice(typeof result === 'string' ? result : '')
    }, error => {
      if (!signal.aborted && revision === generation) notice(error.message, true)
    }).finally(() => {
      if (pending === job) { pending = undefined; content.removeAttribute('aria-busy') }
    })
  }
  function stopLogin() {
    if (!login) return
    clearTimeout(login.timer)
    void apiRequest('/apps/github/authorization', {
      method: 'POST', headers: { 'x-flowx-apps': '1' }, body: { ticket: login.ticket, cancel: true },
    }).catch(() => {})
    login = undefined
  }
  function close() {
    generation++
    stage = undefined
    clearTimeout(timer)
    stopLogin()
    panel.hidden = true
    pending = reading = undefined
    content.removeAttribute('aria-busy')
  }
  signal.addEventListener('abort', close, { once: true })
  function page(name, node) {
    stage = name
    panel.hidden = false
    notice('')
    content.replaceChildren(node)
    scrollContainer.scrollTop = 0
  }
  function renderHistory() {
    account.textContent = data.account ? 'GitHub · @' + data.account : '请连接 GitHub 查看审核进度'
    const all = [...data.drafts.map(d => ({ ...d, status: 'draft' })), ...data.records]
    const top = scrollContainer.scrollTop
    const focused = document.activeElement
    const rows = new Map([...list.children].map(node => [node.dataset.key, node]))
    const next = all.map(row => {
      const key = row.id || 'draft:' + row.name
      const signature = JSON.stringify(row)
      const old = rows.get(key)
      if (old?.signature === signature) return old
      const draft = row.status === 'draft'
      const edit = draft ? '继续编辑' : row.status === 'published' ? '发布新版本' :
        row.status === 'closed' ? '重新投稿' : row.status === 'failed' ? '继续提交' : '更新投稿'
      const node = h('article', { 'data-key': key, 'data-status': row.status },
        h('div', {}, h('strong', { text: row.fields.title || row.name }),
          h('span', { text: ' · ' + row.version }), h('p', { text: row.name + ' · ' + labels[row.status] }),
          row.detail && h('small', { text: row.detail })),
        actions(row.number && link('查看 PR #' + row.number, 'https://github.com/wwog/flowx/pull/' + row.number),
          draft && button('删除草稿', () => run(async () => { await post('discard', { name: row.name }); await load() })),
          row.status === 'published' && button('查看市场', () => showMarket(row.name)),
          !['submitting', 'merged'].includes(row.status) && button(edit, () => choose(row))))
      node.signature = signature
      return node
    })
    if (!next.length) next.push(h('p', { text: '暂无投稿。提交插件后，可在这里跟踪检查和审核进度。' }))
    if (list.children.length !== next.length || next.some((n, i) => n !== list.children[i])) list.replaceChildren(...next)
    scrollContainer.scrollTop = top
    if (list.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true })
  }

  async function load(sync = false) {
    const revision = generation
    const read = reading = {}
    if (sync && data?.account && data.records.some(r => !['published', 'closed'].includes(r.status))) await post('refresh')
    const result = await apiRequest(base, { signal })
    if (read !== reading || revision !== generation || signal.aborted) return
    const accountChanged = data?.account !== result.account || data?.enabled !== result.enabled
    data = result
    if (stage === 'history') renderHistory()
    if (stage === 'confirm' && editor?.account !== result.account) {
      page('edit', editor.form)
      notice('GitHub 账号已变化，请重新检查', true)
    }
    if (stage === 'edit' && !login && (accountChanged || editor.needsAuth)) editor.updateAccount()
    if (stage === 'progress') notice(result.records.find(r => r.name === editor.name)?.detail || '正在提交…')
    return data.error
  }
  function schedule() {
    clearTimeout(timer)
    if (stage !== 'history') return
    timer = setTimeout(async () => {
      try {
        if (!document.hidden && !pending && stage === 'history') await load(true)
      } catch (error) { if (stage === 'history') notice(error.message, true) }
      schedule()
    }, 30000)
  }
  function changed() {
    if (stage && !login) void load().catch(() => {})
  }

  function choose(row) {
    const revision = generation
    const picker = h('select', { class: 'fx-plugin-input', 'aria-label': '投稿来源' },
      data.sources.map(value => {
        const [kind, name] = value.split(':')
        return h('option', { value, text: name + ' · ' + sources[kind] })
      }), h('option', { value: 'folder', text: '选择插件文件夹…' }))
    const folder = h('input', { type: 'file', webkitdirectory: true, multiple: true, 'aria-label': '插件文件夹' })
    if (row) picker.value = data.sources.includes(row.source) ? row.source : 'folder'
    const hint = h('p', {})
    picker.onchange = () => {
      folder.hidden = picker.value !== 'folder'
      hint.textContent = picker.value.startsWith('installed:') ? '当前为安装副本。请核实作者身份与再发布权，谨防夹带本地数据。'
        : '选择直接包含 plugin.json 的目录。文件夹草稿仅保留文案，继续编辑时需重新选择文件。'
    }
    picker.onchange()
    async function inspect() {
      const source = picker.value
      const input = { source }
      if (source === 'folder') {
        input.files = []
        let size = 0
        for (const file of folder.files) {
          const path = file.webkitRelativePath.split('/').slice(1).join('/')
          if (/(^|\/)(\.git|node_modules|data|logs?|cache|coverage)(\/|$)/i.test(path)) continue
          if ((size += file.size) > 16 * 1024 * 1024 || input.files.length >= 4000) throw new Error('插件限 4000 个文件、16 MiB')
          input.files.push({ path, contentBase64: await readFileBase64(file) })
        }
        if (!input.files.length) throw new Error('请先选择插件文件夹')
      }
      const result = await post('inspect', input)
      if (stage !== 'choose' || revision !== generation || picker.value !== source) return
      if (row?.name && row.name !== result.name) throw new Error('请选择 ' + row.name + ' 的源码')
      edit(input, result, row)
    }
    page('choose', h('div', {}, h('h2', { text: '1 · 选择插件' }), picker, folder, hint,
      actions(button('下一步', () => run(inspect, '正在静态检查源码…'), true))))
  }

  async function connect(box) {
    const before = editor
    const result = await post('connect', {}, '/apps/github')
    if (stage !== 'edit' || editor !== before) {
      await post('authorization', { ticket: result.ticket, cancel: true }, '/apps/github')
      return
    }
    const attempt = login = { ticket: result.ticket }
    const cancel = () => { stopLogin(); editor.updateAccount() }
    box.replaceChildren(h('span', { text: '在 GitHub 输入一次性代码' }), h('strong', { text: result.userCode }),
      link('前往授权', result.url), button('取消授权', cancel))
    async function poll() {
      if (attempt !== login) return
      try {
        const state = await post('authorization', { ticket: result.ticket }, '/apps/github')
        if (attempt !== login) return
        if (state.status === 'pending') { attempt.timer = setTimeout(poll, 2000); return }
        login = undefined
        editor.needsAuth = true
        if (state.status !== 'connected') throw new Error('授权未完成或已过期，请重新连接')
        await load()
        notice('GitHub 已连接，可以检查投稿')
      } catch (error) { cancel(); notice(error.message, true) }
    }
    attempt.timer = setTimeout(poll, 2000)
  }

  function edit(input, info, row) {
    const { name, version, icons } = info
    const field = (label, value, multiline = false) => {
      const attrs = { class: 'fx-plugin-input', 'aria-label': label }
      return multiline ? h('textarea', { ...attrs, rows: 3, text: value }) : h('input', { ...attrs, value })
    }
    const saved = row?.fields
    const title = field('展示名称', saved?.title ?? info.title)
    const description = field('简介', saved?.description ?? info.description, true)
    const types = field('分类', (saved?.types || info.types).join('、'))
    const notes = field('更新说明', end.includes(row?.status) ? '' : saved?.notes || '', true)
    const image = h('select', { class: 'fx-plugin-input', 'aria-label': '图标' },
      h('option', { value: '', text: '默认图标' }), icons.map(value => h('option', { value, text: value })))
    image.value = saved?.image ?? icons.find(path => /^icon\./i.test(path)) ?? ''
    const values = () => ({ ...input, title: title.value, description: description.value,
      types: types.value.split(/[,，、]/), notes: notes.value, image: image.value })
    const auth = actions()
    const check = button('检查并预览', () => run(async () => {
      const fields = values()
      const revision = generation
      const preview = await post('preview', fields)
      if (stage === 'edit' && revision === generation) {
        if (JSON.stringify(fields) !== JSON.stringify(values())) throw new Error('文案已修改，请重新检查')
        confirm(fields, preview)
      }
    }, '正在核对官方市场和维护者…'), true)
    const updateAccount = () => {
      editor.needsAuth = false
      check.disabled = !data.account
      auth.replaceChildren(data.enabled ? button(data.account ? '重新授权' : '连接 GitHub', () => run(() => connect(auth)))
        : h('span', { text: '请先启用 GitHub 连接插件' }), h('span', { text: data.account ? '@' + data.account : '' }))
    }
    const label = (text, control) => h('label', {}, text, control)
    const form = h('div', { class: 'fx-post-form' }, h('h2', { text: '2 · ' + name + '  ' + version }),
      label('展示名称', title), label('简介', description), label('分类（用顿号分隔）', types),
      actions(['功能增强', '工作流节点', 'Apps 连接', 'UI 增强'].map(type => button('+ ' + type, () => {
        types.value = [...new Set([...types.value.split(/[,，、]/).map(t => t.trim()).filter(Boolean), type])].join('、')
      }))), label('图标 · 插件内图片，最大 256 KiB', image), label('更新说明', notes),
      h('p', { text: 'GitHub OAuth 固定申请 public_repo，可读写你有权限的公开仓库。只有确认投稿后才会写入 GitHub。' }),
      auth, actions(button('上一步', () => { stopLogin(); choose(row) }),
        button('保存草稿', () => run(async () => { await post('draft', values()); return '已保存草稿' })), check))
    editor = { name, form, updateAccount }
    updateAccount()
    page('edit', form)
  }

  function confirm(input, preview) {
    editor.account = preview.account
    const { entry, previous, changes, body, number } = preview
    const revision = generation
    const file = h('select', { class: 'fx-plugin-input', 'aria-label': '查看文件内容' },
      changes.map(c => h('option', { value: c.path, text: c.action + ' · ' + c.path })))
    const contents = h('div', {})
    file.onchange = () => contents.replaceChildren()
    const inspect = button('查看内容', () => run(async () => {
      const path = file.value
      const text = await post('file', { ...input, ticket: preview.ticket, path })
      if (revision !== generation || stage !== 'confirm' || file.value !== path) return
      contents.replaceChildren(...[['previous', '市场原文件'], ['current', '即将提交']].flatMap(([key, label]) =>
        text[key] === undefined ? [] : [h('strong', { text: label }), h('pre', { text: text[key] || '（空文件）' })]))
    }, '正在核对文件…'))
    const agree = h('input', { type: 'checkbox' })
    const back = button('返回编辑', () => page('edit', editor.form))
    const submit = button(number ? '确认并更新 PR #' + number : '确认并提交 PR', async () => {
      if (!agree.checked || pending) return
      submit.disabled = back.disabled = agree.disabled = inspect.disabled = true
      stage = 'progress'
      notice('正在核对文件和账号…')
      try {
        await post('submit', { ...input, ticket: preview.ticket, confirm: true })
        if (stage === 'progress' && generation === revision) open()
      } catch (error) {
        if (stage !== 'progress' || generation !== revision) return
        page('edit', editor.form)
        notice(error.message + '。请重新检查后继续。', true)
      }
    }, true)
    submit.disabled = true
    agree.onchange = () => { submit.disabled = !agree.checked }
    page('confirm', h('div', { class: 'fx-post-form' },
      h('h2', { text: '3 · 核对公开内容' }),
      h('article', {}, preview.icon && h('img', { width: 52, height: 52, src: preview.icon, alt: '' }),
        h('div', {}, h('strong', { text: entry.title + ' · ' + entry.version }),
          h('p', { text: entry.description }), h('small', { text: entry.types?.join(' · ') || '其他' }))),
      h('div', { text: (previous ? '更新 ' + previous + ' → ' + entry.version : '首次上架') + ' · ' +
        preview.filesCount + ' 个文件 · ' + Math.ceil(preview.size / 1024) + ' KiB' }),
      h('small', { text: '清单、入口、版本和路径检查通过。未检测到明显密钥，仍请人工检查源码。' + preview.warnings.join('。') }),
      h('details', { open: true }, h('summary', { text: '文件变化 · examples/external-plugins/' + entry.name }),
        h('pre', { text: changes.map(c => c.action + '  ' + c.path + '  (' + c.size + ' B)').join('\n') })),
      actions(file, inspect), contents,
      h('details', {}, h('summary', { text: '注册内容（静态分析）' }),
        h('pre', { text: Object.entries(preview.registrations || {}).filter(([, items]) => items.length)
          .map(([group, items]) => group + ' · ' + items.join('、')).join('\n') || '未识别到注册项' })),
      h('details', {}, h('summary', { text: '市场索引与 PR 说明' }),
        h('pre', { text: JSON.stringify(entry, null, 2) + '\n\n' + preview.title + '\n\n' + body })),
      h('h2', { text: '4 · 确认公开提交' }),
      h('p', { text: '将以 @' + preview.account + ' 的身份' + (preview.account.toLowerCase() === 'wwog' ?
        '创建或更新同仓投稿分支' : '创建或复用公开 Fork 并推送投稿分支') + '，向 wwog/flowx 的 main 提交 PR。合并后才会上架。' }),
      h('label', { class: 'fx-post-consent' }, agree, '我已检查文件，确认有权公开发布以上内容'), actions(back, submit)))
  }

  function open(source) {
    if ((!source && stage === 'history') || (source && stage && stage !== 'history')) return
    close()
    editor = undefined
    const revision = generation
    page('history', history)
    run(async () => {
      await load()
      if (revision !== generation) return
      if (source) choose(source === true ? undefined : { source })
      else { schedule(); return load(true) }
    }, '正在读取投稿…')
  }
  return { panel, open, close, changed }
}
