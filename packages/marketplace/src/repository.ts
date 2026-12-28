import { execFile } from 'node:child_process'
import { lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, posix } from 'node:path'
import { promisify } from 'node:util'
import { HttpError } from '@flowx/server'
import { defaultRepository, parseIndex, type Listing, type Repository } from './catalog.ts'

const run = promisify(execFile)
const indexLimit = 1024 * 1024
const imageLimit = 256 * 1024
export const imageTypes = new Map([
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.webp', 'image/webp'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
])

export interface Snapshot {
  revision: string
  plugins: Listing[]
  source: 'git'
  prefetchImages(paths: string[]): Promise<void>
  readImage(path: string): Promise<Buffer>
  pluginDirectory(dir: string): Promise<string>
}

async function gitSnapshot(repo: Repository, root: string, signal: AbortSignal): Promise<Snapshot> {
  const git = async (args: string[], maxBuffer = indexLimit) => {
    signal.throwIfAborted()
    const result = await run('git', ['--literal-pathspecs', ...args], {
      cwd: root, signal, maxBuffer, encoding: 'buffer',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: new URL(repo.url).protocol.slice(0, -1) },
    })
    return result.stdout
  }
  const read = (path: string, limit: number) => git(['cat-file', 'blob', 'HEAD:' + posix.join(repo.dir, path)], limit)
  async function prefetchImages(paths: string[]) {
    // Partial clones otherwise open a separate network connection per cat-file.
    const files = paths.map(path => posix.join(repo.dir, path))
    const tree = await git(['ls-tree', '-z', 'HEAD', '--', ...files])
    const ids = tree.toString().split('\0').flatMap(line => {
      const match = /^100[0-7]{3} blob ([a-f0-9]+)\t/.exec(line)
      return match ? [match[1]] : []
    })
    // Advertising HEAD as a common commit would let the server omit its missing blobs.
    if (ids.length) await git(['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--quiet',
      '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--filter=blob:none', 'origin', ...new Set(ids)])
  }
  let revision
  try {
    await git(['clone', '--quiet', '--depth=1', '--no-checkout', '--filter=blob:none',
      ...(repo.ref ? ['--branch', repo.ref] : []), '--', repo.url, '.'])
    revision = (await git(['rev-parse', 'HEAD'])).toString().trim()
  } catch {
    throw new HttpError(502, 'MARKET_FETCH_FAILED', '无法下载市场仓库，请检查 Git、网络、仓库地址和分支')
  }
  let nextDirectory = 0
  async function pluginDirectory(dir: string) {
    const path = posix.join(repo.dir, dir)
    const entry = await git(['ls-tree', '-z', 'HEAD', '--', path])
    if (!entry.toString().startsWith('040000 tree ')) {
      throw new HttpError(400, 'INVALID_MARKET_PATH', '市场目录不存在或不是普通目录：' + path)
    }
    // A path checkout lazy-fetches one blob at a time. read-tree -u fetches
    // the whole subtree in one request, isolated from other items in a batch.
    for (let attempt = 0; attempt < 2; attempt++) {
      const folder = 'plugin-' + ++nextDirectory
      try {
        await git(['read-tree', '-u', '--prefix=' + folder + '/', 'HEAD:' + path])
      } catch {
        // Retry a failed lazy fetch once, without mixing in partial files.
        if (signal.aborted) break
        continue
      }
      const directory = join(root, folder)
      if (!lstatSync(directory).isDirectory()) throw new HttpError(400, 'INVALID_MARKET_PATH', '无效的市场目录：' + path)
      return directory
    }
    throw new HttpError(502, 'MARKET_DOWNLOAD_FAILED', '无法下载插件目录：' + path)
  }
  let index
  try {
    index = await read('index.jsonl', indexLimit)
  } catch {
    throw new HttpError(400, 'MARKET_INDEX_MISSING', '无法读取市场目录中的 index.jsonl，请检查路径和文件大小（上限 1 MiB）')
  }
  return { revision, plugins: parseIndex(index.toString()), source: 'git', prefetchImages, readImage: path => read(path, imageLimit), pluginDirectory }
}

export async function withRepository<T>(
  repo: Repository, signal: AbortSignal, revision: string | undefined,
  work: (snapshot: Snapshot) => Promise<T>,
  options: { preview?: boolean; changed?: (snapshot: Snapshot) => Promise<void> } = {},
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'flowx-market-'))
  const builtin = repo.id === defaultRepository.id
  const deadline = AbortSignal.timeout(revision ? 120_000 : builtin ? 10_000 : 30_000)
  try {
    const snapshot = await gitSnapshot(repo, root, AbortSignal.any([signal, deadline]))
    signal.throwIfAborted()
    if (revision && revision !== snapshot.revision) {
      await options.changed?.(snapshot)
      signal.throwIfAborted()
      // Only previews may follow the branch after it changes.
      if (!options.preview) {
        throw new HttpError(409, 'MARKET_CHANGED', '仓库已更新，请重新核对插件')
      }
    }
    return await work(snapshot)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

export type Catalog = Pick<Snapshot, 'source' | 'revision' | 'plugins'> & { repository: Repository }

export function catalog(repo: Repository, signal: AbortSignal, previous?: Catalog): Promise<Catalog> {
  return withRepository(repo, signal, undefined, snapshot =>
    snapshotCatalog(repo, snapshot, signal, previous?.revision === snapshot.revision ? previous : undefined))
}

export async function snapshotCatalog(repo: Repository, snapshot: Snapshot, signal: AbortSignal, previous?: Catalog): Promise<Catalog> {
  let budget = 4 * 1024 * 1024
  const pending = []
  for (const [i, plugin] of snapshot.plugins.entries()) {
    if (!plugin.image || plugin.image.startsWith('https://')) continue
    const path = plugin.image
    const type = imageTypes.get(extname(path).toLowerCase())
    delete plugin.image
    if (!type) continue
    // The same Git revision fixes both index order and image contents.
    const cached = previous?.plugins[i]?.image
    if (cached) {
      plugin.image = cached
      budget -= Buffer.byteLength(cached.slice(cached.indexOf(',') + 1), 'base64')
    } else pending.push({ plugin, path, type })
  }
  let added = false
  for (let i = 0; i < pending.length && budget > 0; i += 32) {
    const batch = pending.slice(i, i + 32)
    if (batch.length > 1) {
      try {
        await snapshot.prefetchImages(batch.map(item => item.path))
      } catch {
        // Fall back to individual reads on servers that reject object IDs.
        signal.throwIfAborted()
      }
    }
    for (const { plugin, path, type } of batch) {
      if (!budget) break
      try {
        const bytes = await snapshot.readImage(path)
        if (bytes.length && bytes.length <= budget) {
          plugin.image = 'data:' + type + ';base64,' + bytes.toString('base64')
          budget -= bytes.length
          added = true
        }
      } catch {
        // An unavailable thumbnail should not hide a usable plugin.
        signal.throwIfAborted()
      }
    }
  }
  if (previous && !added) return previous
  return { repository: repo, revision: snapshot.revision, source: snapshot.source, plugins: snapshot.plugins }
}
