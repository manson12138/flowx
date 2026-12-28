import type { PluginStorage } from '@flowx/kernel'
import { platformError } from '@flowx/host'
import { isNewer } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { defaultRepository, marketOwner, type Listing, type Repository } from './catalog.ts'
import type { Catalog } from './repository.ts'

type Candidate = Pick<Listing, 'name' | 'title' | 'description' | 'types' | 'version' | 'platforms'> & { platformError?: string }
type Update = Candidate & Pick<Catalog, 'revision' | 'source' | 'repository'> & { version: string; updateFrom: string }
type ReadCatalog = (repo: Repository, signal: AbortSignal, previous?: Catalog) => Promise<Catalog>

export class MarketUpdates {
  private readonly indexes = new Map<string, {
    revision: string; source: Catalog['source']; imageCount: number; entries: Map<string, Candidate>; owners: Map<string, string>
  }>()
  private readonly pending = new Map<string, { controller: AbortController; done: PromiseWithResolvers<void> }>()
  private readonly queue: Repository[] = []
  private workers = 0
  private readonly failed = new Set<string>()
  private readonly storage: PluginStorage
  private readonly read: ReadCatalog
  private readonly notify: () => void

  constructor(storage: PluginStorage, read: ReadCatalog, notify: () => void) {
    this.storage = storage
    this.read = read
    this.notify = notify
  }

  private cached(id: string) {
    const cached = this.storage.get('catalog:' + id) as Catalog | undefined
    if (cached && id === defaultRepository.id) {
      const { url, ref, dir } = cached.repository
      if (url !== defaultRepository.url || ref !== defaultRepository.ref || dir !== defaultRepository.dir) return
    }
    return cached
  }

  // Only a cold read waits for Git. Closing a view never cancels the host's refresh.
  async getCatalog(id: string) {
    const cached = this.cached(id)
    if (cached) return cached
    await this.pending.get(id)?.done.promise
    const result = this.cached(id)
    if (!result) throw new HttpError(503, 'MARKET_UNAVAILABLE', '无法读取市场索引，请刷新重试')
    return result
  }

  // Search and update badges share a lightweight index, without thumbnails.
  private index({ repository, revision, source, plugins }: Catalog) {
    const entries = new Map<string, Candidate>()
    const owners = new Map<string, string>()
    for (const { name, version, title, description, types, owner, platforms } of plugins) {
      entries.set(name, { name, version, title, description, types,
        ...(platforms && { platforms, platformError: platformError(platforms) }) })
      if (owner) owners.set(name, owner)
    }
    const imageCount = plugins.filter(item => item.image).length
    this.indexes.set(repository.id, { revision, source, imageCount, entries, owners })
  }

  private restore(id: string) {
    const cached = this.cached(id)
    if (cached && !this.indexes.has(id)) this.index(cached)
    return cached
  }

  revision(id: string) {
    return this.indexes.get(id)?.revision
  }

  remember(result: Catalog) {
    const id = result.repository.id
    this.storage.set('catalog:' + id, result)
    this.index(result)
    this.failed.delete(id)
  }

  remove(id: string) {
    this.storage.delete('catalog:' + id)
    const job = this.pending.get(id)
    job?.controller.abort()
    job?.done.resolve()
    this.pending.delete(id)
    this.failed.delete(id)
    this.indexes.delete(id)
  }

  async search(repositories: () => Repository[], query: string, signal: AbortSignal) {
    // Join a cold startup read. A search never initiates or cancels a Git fetch.
    const pending = []
    for (const { id } of repositories()) {
      if (!this.indexes.has(id)) this.restore(id)
      const job = this.pending.get(id)
      if (job && !this.indexes.has(id)) pending.push(job.done.promise)
    }
    if (pending.length) {
      const cancelled = Promise.withResolvers<void>()
      const stop = () => cancelled.resolve()
      signal.addEventListener('abort', stop, { once: true })
      try {
        signal.throwIfAborted()
        await Promise.race([Promise.all(pending), cancelled.promise])
      } finally { signal.removeEventListener('abort', stop) }
    }
    signal.throwIfAborted()
    const repos = repositories()
    const matches = []
    let unavailable = 0
    let stale = 0
    const normalized = query.trim().toLowerCase()
    const terms = normalized.split(/\s+/)
    for (const { id } of repos) {
      const index = this.indexes.get(id)
      if (!index) { unavailable++; continue }
      if (this.failed.has(id)) stale++
      for (const item of index.entries.values()) {
        const { name, title, description, types } = item
        const text = [name, title, description, ...(types ?? [])].join(' ').toLowerCase()
        if (terms.every(term => text.includes(term))) matches.push({ repositoryId: id, revision: index.revision, ...item })
      }
    }
    // Prioritize exact names across all markets before paging by configured order.
    const exact = (item: Candidate) => item.name.toLowerCase() === normalized || item.title?.toLowerCase() === normalized
    if (normalized) matches.sort((a, b) => Number(exact(b)) - Number(exact(a)))
    return { markets: repos.length, unavailable, stale, matches }
  }

  summary(installed: Map<string, string>, repos: Repository[]) {
    const newest = new Map<string, Update>()
    const owners = new Map<string, string | undefined>()
    const repositories: Record<string, number> = {}
    // Ties follow configured order, regardless of which request finished first.
    const catalogs = repos.map(repository => {
      // A repository can still be queued behind the first three reads.
      if (!this.indexes.has(repository.id)) this.restore(repository.id)
      const index = this.indexes.get(repository.id)
      const updateFrom: Record<string, string> = {}
      const state = { repository, revision: index?.revision, imageCount: index?.imageCount, checking: this.pending.has(repository.id), updateFrom }
      if (!index) return state
      let count = 0
      for (const [name, current] of installed) {
        const item = index.entries.get(name)
        // Only attribute an untracked copy when all exact matches agree.
        if (item?.version === current) {
          const owner = marketOwner(repository, index.owners.get(name))
          if (!owners.has(name)) owners.set(name, owner)
          else if (owners.get(name) !== owner) owners.set(name, undefined)
        }
        if (!item?.version || item.platformError || !isNewer(item.version, current)) continue
        updateFrom[name] = current
        count++
        const best = newest.get(name)
        if (!best || isNewer(item.version, best.version)) {
          newest.set(name, { ...item, version: item.version, updateFrom: current, repository, revision: index.revision, source: index.source })
        }
      }
      if (count) repositories[repository.id] = count
      return state
    })
    const plugins = [...newest.values()].sort((a, b) => a.name.localeCompare(b.name))
    return { count: plugins.length, repositories, plugins, catalogs, installed: Object.fromEntries(installed),
      owners: Object.fromEntries([...owners].filter(([, owner]) => owner)),
      checking: this.pending.size > 0, failed: [...this.failed] }
  }

  check(repos: Repository[], signal: AbortSignal) {
    if (signal.aborted || (repos.length > 1 && this.pending.size)) return
    const queued = this.queue.length
    for (const repo of repos) {
      if (this.pending.has(repo.id)) continue
      this.pending.set(repo.id, { controller: new AbortController(), done: Promise.withResolvers<void>() })
      this.queue.push(repo)
    }
    if (this.queue.length === queued) return
    this.notify()
    while (this.workers < 3 && this.queue.length) void this.worker(signal)
  }

  private async worker(signal: AbortSignal) {
    this.workers++
    try {
      while (this.queue.length) {
        const repo = this.queue.shift()!
        const job = this.pending.get(repo.id)
        if (!job) continue
        const request = AbortSignal.any([signal, job.controller.signal])
        let previous: Catalog | undefined
        try {
          request.throwIfAborted()
          previous = this.restore(repo.id)
          const result = await this.read(repo, request, previous)
          // A concurrent preview may already have saved a newer snapshot.
          if (request.aborted || this.revision(repo.id) !== previous?.revision) continue
          if (result === previous) this.failed.delete(repo.id)
          else this.remember(result)
        } catch {
          if (!request.aborted && this.revision(repo.id) === previous?.revision) this.failed.add(repo.id)
        } finally {
          this.pending.delete(repo.id)
          job.done.resolve()
          if (!request.aborted) this.notify()
        }
      }
    } finally {
      this.workers--
    }
  }
}
