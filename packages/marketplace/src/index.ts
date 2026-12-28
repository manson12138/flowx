import { submissions } from './submissions.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@flowx/kernel'
import { platformError } from '@flowx/host'
import { isNewer, type PluginInstaller } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { openFlowxDatabase, withTransaction } from '@flowx/sqlite'
import { defaultRepository, marketOwner, repositoryInput, type Repository } from './catalog.ts'
import { catalog, snapshotCatalog, withRepository, type Catalog } from './repository.ts'
import { MarketUpdates } from './updates.ts'

declare module '@flowx/kernel' {
  interface Context {
    marketplaceRequestInstall?: (repositoryId: string, name: string, revision: string, signal: AbortSignal,
      approve: (detail: string, signal: AbortSignal) => Promise<boolean>) => Promise<{
        name: string; version: string; enabled: boolean; active: boolean; hotReloaded: boolean; restartRequired: boolean
      }>
    marketplaceSearch?: (query: string, signal: AbortSignal) => ReturnType<MarketUpdates['search']>
  }
}

function body(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'BAD_REQUEST', '请提交 JSON 对象')
  return value as Record<string, unknown>
}

export const inject = ['server', 'pluginInstaller']

export function apply(ctx: Context, config: unknown) {
  const { dataDir } = config as { dataDir: string }
  const db = openFlowxDatabase(dataDir)
  db.exec(`CREATE TABLE IF NOT EXISTS marketplace_repositories (
    id TEXT PRIMARY KEY, url TEXT NOT NULL, ref TEXT NOT NULL, dir TEXT NOT NULL, UNIQUE(url, ref, dir)
  )`)
  const installer = ctx.get<PluginInstaller>('pluginInstaller')!
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  const operation = (signal: AbortSignal) => AbortSignal.any([signal, lifetime.signal])
  const repositories = () => [
    defaultRepository,
    ...db.prepare('SELECT id, url, ref, dir FROM marketplace_repositories ORDER BY rowid').all() as unknown as Repository[],
  ]
  function find(id: string) {
    const repo = repositories().find(item => item.id === id)
    if (!repo) throw new HttpError(404, 'MARKET_NOT_FOUND', '未找到市场仓库')
    return repo
  }

  const notify = () => ctx.emit('flowx/client-invalidate', 'marketplace')
  const updates = new MarketUpdates(ctx.storage, catalog, notify)
  ctx.provide('marketplaceSearch', (query: string, signal: AbortSignal) =>
    updates.search(repositories, query, operation(signal)))
  submissions(ctx, installer, dataDir, updates, lifetime.signal)
  ctx.on('flowx/plugins-changed', notify)
  ctx.on('flowx/bindings-changed', notify)
  const check = () => updates.check(repositories(), lifetime.signal)
  ctx.on('flowx/host-ready', check)
  ctx.server.route('GET', '/api/marketplace/updates', () => ({
    ...updates.summary(installer.installedVersions(), repositories()),
    githubConnected: !!ctx.apps?.hasBinding('github'),
  }))
  ctx.server.route('POST', '/api/marketplace/updates/refresh', () => {
    check()
    return { ok: true }
  })

  function listings(result: Catalog) {
    const versions = installer.installedVersions()
    return { ...result, plugins: result.plugins.map(item => {
      const current = versions.get(item.name)
      const issue = platformError(item.platforms)
      return { ...item, owner: marketOwner(result.repository, item.owner),
        platformError: issue, ...(!issue && current && isNewer(item.version, current) && { updateFrom: current }) }
    }) }
  }

  const base = '/api/marketplace/repositories'
  ctx.server.route('GET', base, () => ({ repositories: repositories() }))
  ctx.server.route('POST', base, async request => {
    const repo = { id: randomUUID(), ...repositoryInput(body(request.body)) }
    const duplicate = new HttpError(409, 'MARKET_EXISTS', '该市场仓库已添加')
    if (repositories().some(item => item.url === repo.url && item.ref === repo.ref && item.dir === repo.dir)) throw duplicate
    const signal = operation(request.signal)
    const result = await catalog(repo, signal)
    signal.throwIfAborted()
    withTransaction(db, () => {
      const added = db.prepare('INSERT OR IGNORE INTO marketplace_repositories (id, url, ref, dir) VALUES (?, ?, ?, ?)')
        .run(repo.id, repo.url, repo.ref, repo.dir)
      if (!added.changes) throw duplicate
      updates.remember(result)
    })
    notify()
    return listings(result)
  })
  ctx.server.route('DELETE', base + '/:id', request => {
    const repo = find(request.params.id)
    if (repo.id === defaultRepository.id) throw new HttpError(403, 'DEFAULT_MARKET', '默认市场不可移除')
    withTransaction(db, () => {
      db.prepare('DELETE FROM marketplace_repositories WHERE id = ?').run(repo.id)
      updates.remove(repo.id)
    })
    notify()
    return { ok: true }
  })
  ctx.server.route('POST', base + '/:id/refresh', request => {
    updates.check([find(request.params.id)], lifetime.signal)
    return { ok: true }
  })
  ctx.server.route('GET', base + '/:id/plugins', async request => {
    const repo = find(request.params.id)
    return listings(await updates.getCatalog(repo.id))
  })

  // Downloads run independently. Queue only the operations that share the
  // plugin manager's exclusive lock, never the wait for user approval.
  let installing = Promise.resolve()
  async function processMarket(repo: Repository, action: string, data: Record<string, unknown>, signal: AbortSignal) {
    const { revision } = data
    const batch = action !== 'install' && Array.isArray(data.items)
    const items = batch ? data.items as unknown[] : [data]
    if (typeof revision !== 'string' || !revision || !items.length) {
      throw new HttpError(400, 'BAD_REQUEST', '请选择插件并提供市场版本')
    }
    const seen = new Set<string>()
    const choices = items.map(value => {
      const { name, updateFrom, fingerprint } = body(value)
      if (typeof name !== 'string' || !name || seen.has(name) ||
          (action === 'update' && (typeof fingerprint !== 'string' || !fingerprint || !updateFrom)) ||
          (updateFrom !== undefined && (action === 'install' || typeof updateFrom !== 'string' || !updateFrom))) {
        throw new HttpError(400, 'BAD_REQUEST', '请核对插件名称、本地版本和审批信息')
      }
      seen.add(name)
      return { name, updateFrom, fingerprint }
    })
    const previous = updates.revision(repo.id)
    const preview = action === 'preview'
    return withRepository(repo, signal, revision, async snapshot => {
      const reviewed = preview ? { revision: snapshot.revision, source: snapshot.source } : {}
      const entries = new Map(snapshot.plugins.map(entry => [entry.name, entry]))
      const results = []
      for (const choice of choices) {
        try {
          const entry = entries.get(choice.name)
          if (!entry) throw new HttpError(404, 'MARKET_PLUGIN_NOT_FOUND', '市场中没有这个插件')
          const issue = platformError(entry.platforms)
          if (issue) throw new HttpError(409, 'UNSUPPORTED_PLATFORM', issue)
          const dir = await snapshot.pluginDirectory(entry.dir)
          const task = installing.then(() => {
            signal.throwIfAborted()
            find(repo.id)
            const owner = marketOwner(repo, entry.owner)
            return installer.installDirectory(dir, { ...entry, owner }, signal, { ...choice, preview })
          })
          installing = task.then(() => {}, () => {})
          const result = await task
          if (!batch) return { ...result, ...reviewed }
          results.push(result)
        } catch (error) {
          signal.throwIfAborted()
          if (!batch || !(error instanceof HttpError)) throw error
          results.push({ name: choice.name, error: { code: error.code, message: error.message } })
        }
      }
      return { results, ...reviewed }
    }, {
      preview,
      async changed(snapshot) {
        if (previous === snapshot.revision || updates.revision(repo.id) !== previous) return
        const result = await snapshotCatalog(repo, snapshot, signal)
        signal.throwIfAborted()
        find(repo.id)
        if (updates.revision(repo.id) !== previous) return
        updates.remember(result)
        notify()
      },
    })
  }
  for (const action of ['preview', 'install', 'update']) {
    ctx.server.route('POST', base + '/:id/' + action, request =>
      processMarket(find(request.params.id), action, body(request.body), operation(request.signal)))
  }

  // A linked owner approves the exact preview. Never keep the installer lock while waiting for a reply.
  ctx.provide<NonNullable<Context['marketplaceRequestInstall']>>('marketplaceRequestInstall',
    async (id, name, revision, request, approve) => {
      const signal = operation(request)
      const repo = find(id)
      const review = await processMarket(repo, 'preview', { revision, name }, signal)
      if (!('fingerprint' in review) || review.revision !== revision || review.plugin.name !== name) {
        throw new HttpError(409, 'MARKET_CHANGED', '市场内容已变化，请重新搜索')
      }
      const source = id === defaultRepository.id ? 'Flowx 默认市场'
        : repo.url.startsWith('file:') ? '本机市场 ' + id : repo.url
      const labels: Record<string, string> = { nodes: '节点', triggers: '触发器', routes: '接口', services: '服务',
        pages: '页面', views: '视图', slots: '插槽', clientServices: '页面服务', requires: '依赖', clientRequires: '页面依赖' }
      const registrations = Object.entries(review.registrations).filter(([, values]) => values.length)
        .map(([kind, values]) => (labels[kind] ?? kind) + ' ' + values.join('、').replace(/[\p{C}\p{Z}]+/gu, ' '))
      const detail = [
        '插件可在本机运行，请仅批准可信来源。',
        '来源 ' + [source, repo.ref, repo.url.startsWith('file:') ? '' : repo.dir, revision.slice(0, 12)].filter(Boolean).join(' · '),
        '版本 ' + review.plugin.version.replace(/[\p{C}\p{Z}]+/gu, ' '),
        ...registrations,
      ].join('\n')
      if (!await approve(detail, signal)) throw new HttpError(403, 'DECLINED', '未批准安装')
      signal.throwIfAborted()
      const result = await processMarket(find(id), 'install', { revision, name, fingerprint: review.fingerprint }, signal)
      if (!('hotReloaded' in result)) throw new Error('Missing install result')
      const { version, enabled, active } = result.plugin
      return { name, version, enabled, active, hotReloaded: result.hotReloaded, restartRequired: result.restartRequired }
    })
}
