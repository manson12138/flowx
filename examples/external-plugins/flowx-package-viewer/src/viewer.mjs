import { randomUUID } from 'node:crypto'
import { canReveal, checkManager, checkUpdates, formulaUpdate, inventory, managers, packageCommand } from './managers.mjs'

export function createViewer(sys, HttpError, events = {}) {
  const state = {
    revision: randomUUID(), progress: '', results: [], scanned: 0, checked: 0,
    managers: Object.entries(managers).map(([id, name]) => ({ id, name, items: [] })),
    finder: Boolean(sys.locate('open')),
  }
  let active
  const fail = (message, status = 400) => { throw new HttpError(status, 'PACKAGE_VIEWER', message) }
  const changed = () => fail('清单已变化，请刷新后重新确认。', 409)
  function progress(value) {
    state.progress = value
    events.progress?.(value)
  }
  function publish() {
    state.revision = randomUUID()
    events.publish?.(state)
  }
  const sameVersion = (a, b) => a.version === b.version && a.build === b.build
  const sameSource = (a, b) => a.path === b.path && sameVersion(a, b) && JSON.stringify(a.via) === JSON.stringify(b.via)
  const rows = () => new Map(state.managers.flatMap(m => m.items.map(i => [i.id, i])))

  async function scan(online) {
    progress(online ? '正在检查更新' : '正在读取本机清单')
    // On first open, show fast providers while a slow CLI is still starting.
    // Later refreshes keep the last complete list until the new one is ready.
    let partial
    function preview() {
      if (state.scanned || partial || !events.publish) return
      partial = setTimeout(() => {
        partial = null
        publish()
      }, 180)
    }
    const previous = rows()
    await Promise.all(state.managers.map(async (old, index) => {
      const { id, name } = old
      try {
        const current = await inventory(id, sys)
        if (!online && !current.missing && !current.error && sameSource(current, old)) {
          current.self = old.self
          current.selfWarning = old.selfWarning
          for (const item of current.items) {
            const before = previous.get(item.id)
            if (before?.version !== item.version || before.source !== item.source || item.note) continue
            item.checked = before.checked
            if (id !== 'brew') item.latest = before.latest
          }
          current.warning = old.warning
        }
        if (online && !current.error && !current.missing) {
          if (!state.scanned) {
            state.managers[index] = current
            preview()
          }
          await Promise.all([
            checkUpdates(current, sys).then(() => {
              for (const item of current.items) item.checked = true
            }).catch(error => { current.warning = '软件包检查失败，' + error.message }),
            checkManager(current, sys).then(update => { current.self = update })
              .catch(error => { current.selfWarning = '管理器检查失败，' + error.message }),
          ])
        }
        state.managers[index] = current
      } catch (error) {
        state.managers[index] = { id, name, items: [], error: error.message }
      }
      preview()
    }))
    clearTimeout(partial)
    const brew = state.managers.find(m => m.id === 'brew')
    for (const manager of state.managers) {
      if (manager.via?.type === 'formula') manager.self = formulaUpdate(manager, brew)
    }
    state.scanned = Date.now()
    if (online) state.checked = state.scanned
  }

  function launch(work) {
    state.results = []
    active = work().catch(error => {
      state.results.push({ name: '软件包管理', error: error.message })
    }).finally(() => {
      state.progress = ''
      active = null
      publish()
    })
  }

  function plan(body) {
    if (body?.revision !== state.revision || !state.scanned) changed()
    const { action, ids, manager } = body
    if (action === 'self') {
      const target = state.managers.find(m => m.id === manager)
      if (!target?.self?.command) fail('没有可用的管理器更新，请先检查更新。')
      return [{ target, name: target.self.label, command: target.self.command }]
    }
    const items = rows()
    if (!['update', 'remove'].includes(action) || !Array.isArray(ids) || !ids.length ||
        ids.length > items.size || (action === 'remove' && ids.length !== 1) || new Set(ids).size !== ids.length) {
      fail('请选择要操作的软件包。')
    }
    return ids.map(id => {
      const item = items.get(id)
      if (!item) changed()
      const command = packageCommand(item, action)
      if (!command) fail('该软件包不支持此操作。')
      const target = state.managers.find(m => m.id === item.manager)
      return { target, name: target.name + ' · ' + item.name, item, command }
    })
  }

  async function execute(jobs, action) {
    const verified = new Map()
    for (const [index, job] of jobs.entries()) {
      sys.signal.throwIfAborted()
      const { target, command, item, name } = job
      progress((index + 1) + '/' + jobs.length + ' · 正在' + (action === 'remove' ? '卸载 ' : '更新 ') + name)
      try {
        // Re-read each affected manager once before writing. Never install a disappeared
        // package or switch update providers just because the displayed snapshot is stale.
        if (!verified.has(target.id)) {
          verified.set(target.id, inventory(target.id, sys).then(m => ({
            ...m, byId: new Map(m.items.map(i => [i.id, i])),
          })))
        }
        const live = await verified.get(target.id)
        if (!sameSource(live, target)) changed()
        if (item) {
          const now = live.byId.get(item.id)
          if (!now || now.version !== item.version || now.ref !== item.ref || now.source !== item.source ||
              (action === 'update' && (now.note || (now.latest && now.latest !== item.latest)))) changed()
        } else if (target.via.type === 'formula') {
          const update = formulaUpdate(live, await inventory('brew', sys))
          if (JSON.stringify(update) !== JSON.stringify(target.self)) changed()
        }
        await sys.run(command, { write: true })
        state.results.push({ name })
      } catch (error) {
        state.results.push({ name, error: error.message })
      }
    }
    await scan(false)
    const current = rows()
    for (const [index, { target, item }] of jobs.entries()) {
      if (state.results[index].error) continue
      const manager = state.managers.find(m => m.id === target.id)
      if (!item) {
        const unchanged = target.via.type === 'formula'
          ? state.managers.find(m => m.id === 'brew')?.items.find(i => i.name === target.via.name)?.version !== target.self.latest
          : sameVersion(manager, target)
        if (!manager.version || unchanged) state.results[index].error = '未能确认管理器升级，请重新检查更新。'
        continue
      }
      const after = current.get(item.id)
      if (manager.error || manager.missing || (action === 'remove' ? after : after?.version !== item.latest)) {
        state.results[index].error = '命令已结束，但未能确认版本变化，请刷新清单核对。'
      }
    }
  }

  return {
    snapshot: () => structuredClone(state),
    refresh(online) {
      if (active) return
      return launch(() => scan(online))
    },
    action(body) {
      if (active) fail('有操作正在进行，请稍后重试。', 409)
      const jobs = plan(body)
      return launch(() => execute(jobs, body.action))
    },
    async reveal(body) {
      const item = rows().get(body?.id)
      if (!item || body.revision !== state.revision) changed()
      if (!canReveal(item, sys)) fail('无法在访达中显示此包。')
      try { await sys.run(['open', '-R', item.location]) }
      catch (error) { fail(error.message) }
      return { ok: true }
    },
    idle: () => active,
  }
}
