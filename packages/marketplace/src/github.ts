import { setTimeout as delay } from 'node:timers/promises'
import type { GitHubSession } from '@flowx/app-github'
import { MAX_UPLOAD_BYTES } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { checkReservation, delisting, type Delisting, type DelistInput } from './delisting.ts'
import { marketplaceSlug } from './catalog.ts'
import { blobId, digest, invalid, publication, publicationFiles, submissionCopy, type Metadata, type Snapshot, type TreeFile } from './publication.ts'

const repo = 'repos/' + marketplaceSlug
export type Submission = {
  id: string; author: number; name: string; version: string; fields: Metadata; source: string
  delist?: Delisting
  branch: string; fork?: string; number?: number; head?: string; pendingHead?: string
  status: 'submitting' | 'failed' | 'checking' | 'review' | 'changes' | 'conflict' | 'merged' | 'published' | 'delisted' | 'closed'
  detail: string; created: number; updated: number
}

export function terminal(row: Submission) {
  return ['merged', 'published', 'delisted', 'closed'].includes(row.status)
}

function stale(message = '市场、账号或文件已经变化，请重新检查后提交'): never {
  throw new HttpError(409, 'SUBMISSION_CHANGED', message)
}

async function readMarket(gh: GitHubSession, name: string, removing: boolean, active?: Submission) {
  if (active && !!active.delist !== removing) {
    throw new HttpError(409, 'SUBMISSION_BUSY', '此插件有其他未完成的申请，请先在「我的投稿」处理原 PR')
  }
  const account = await gh.request('user')
  if (account.id !== gh.id || account.login !== gh.login || (active && (active.author !== gh.id || active.name !== name))) {
    stale('GitHub 投稿账号已变化，请重新连接并检查')
  }
  // The tree endpoint can echo its input commit ID. base_tree needs the actual tree object ID.
  const commit = await gh.request(repo + '/commits/main?per_page=1')
  const base = commit.sha
  const treeId = commit.commit.tree.sha
  const result = await gh.request(repo + '/git/trees/' + treeId + '?recursive=1')
  if (result.truncated) invalid('GitHub 返回的仓库文件列表不完整')
  const tree: TreeFile[] = result.tree
  const read = async (sha: string) => Buffer.from((await gh.request(repo + '/git/blobs/' + sha)).content, 'base64')
  // Generated files can lag a merge. Only the manifest on main is authoritative.
  const path = name + '/plugin.json'
  const manifests = tree.filter(f => f.path.toLowerCase() === path.toLowerCase())
  if (!manifests.length) return { base, treeId, tree, read, before: '' }
  const [manifest] = manifests
  if (manifests.length !== 1 || manifest.path !== path || !['100644', '100755'].includes(manifest.mode) || manifest.size > MAX_UPLOAD_BYTES) {
    invalid('市场清单不可用或名称大小写冲突')
  }
  const bytes = await read(manifest.sha)
  if (blobId(bytes) !== manifest.sha || !Buffer.from(bytes.toString()).equals(bytes)) invalid('市场清单内容不完整')
  let raw
  try { raw = JSON.parse(bytes.toString()) } catch { invalid('市场原清单格式无效') }
  if (raw?.name !== name) invalid('市场清单与插件名称不一致')
  const { title, image, types, banner, maintainers, owner } = raw.marketplace ?? {}
  const before = JSON.stringify({ name, title, version: raw.version, description: raw.description, dir: name,
    image: image && name + '/' + image, types, platforms: raw.platforms, banner, maintainers, owner }) + '\n'
  return { base, treeId, tree, before, read: async (sha: string) => sha === manifest.sha ? bytes : read(sha) }
}

export async function prepareDelist(gh: GitHubSession, input: DelistInput, active?: Submission) {
  const { base, treeId, tree, read, before } = await readMarket(gh, input.name, true, active)
  const plan = await delisting(before, gh.id, input, tree, read)
  const { entry, delist, changes } = plan
  const title = '下架插件 · ' + entry.name + ' ' + entry.version
  const body = [title, '申请人 @' + gh.login + ' · GitHub ID ' + gh.id,
    '## 下架原因 · ' + delist.category, delist.reason.split('\n').map(line => '> ' + line).join('\n'),
    '合并后移除该插件的市场索引和 ' + changes.length + ' 个文件。已安装的副本不受影响，名称保留给原投稿人。',
    '请仓库所有者核对下架理由、用户影响与文件范围后决定是否合并。'].join('\n\n')
  const fingerprint = digest(['delist', gh.id, gh.login, base, plan, active?.id, active?.head, active?.pendingHead])
  return { ...plan, base, tree: treeId, title, body, fingerprint, previous: entry.version }
}

export async function prepare(gh: GitHubSession, source: Snapshot, fields: Metadata, active?: Submission) {
  const { name, version, registrations } = source
  const { base, treeId, tree, read, before } = await readMarket(gh, name, false, active)
  const { entry, previous } = publication(before, gh.id, source, fields, gh.login)
  const snapshot = submissionCopy(source, entry)
  if (!previous) await checkReservation(name, version, gh.id, tree, read)
  const { prefix, changes } = await publicationFiles(snapshot, previous, tree, read)
  const title = (previous ? '更新' : '新增') + '插件 · ' + entry.title + ' ' + version
  const summary = Object.entries(registrations).filter(([, v]) => v.length).map(([k, v]) => '- ' + k + ' · ' + v.length)
  const body = ['## ' + name + ' · ' + version, entry.description, fields.types.join('、'), '投稿人 @' + gh.login,
    '## 注册内容（静态检查）', summary.join('\n') || '未识别到注册项', '## 更新说明', fields.notes || title,
    '已通过本地清单、路径和市场条目检查。请人工核对代码与权限。'].filter(Boolean).join('\n\n')
  const fingerprint = digest([gh.id, gh.login, base, changes, entry, title, body, active?.id, active?.head, active?.pendingHead])
  return { base, tree: treeId, snapshot, changes, prefix, entry, previous, title, body, fingerprint }
}

type Proposal = Awaited<ReturnType<typeof prepare>>
type Removal = Awaited<ReturnType<typeof prepareDelist>>

export async function filePreview(gh: GitHubSession, proposal: Proposal, path: unknown) {
  const item = proposal.changes.find(change => change.path === path)
  if (!item) invalid('只能查看本次投稿中的文件')
  const limit = 512 * 1024
  const large = '文件超过 512 KiB，请在本机或 GitHub 查看'
  const text = (data: Buffer) => data.length > limit ? large :
    data.includes(0) || !Buffer.from(data.toString()).equals(data) ? '二进制文件' : data.toString()
  const local = proposal.snapshot.files.find(file => file.path === path)
  const current = local && text(local.data)
  if (!item.previousSha || item.action === '保留') return { current }
  if (item.previousSize > limit) return { previous: large, current }
  const blob = await gh.request(repo + '/git/blobs/' + item.previousSha)
  const bytes = Buffer.from(blob.content, 'base64')
  if (blobId(bytes) !== item.previousSha) invalid('无法读取原文件')
  return { previous: text(bytes), current }
}

async function fork(gh: GitHubSession, row: Submission, save: () => void, signal: AbortSignal) {
  if (gh.login.toLowerCase() === 'wwog') return repo
  const own = 'repos/' + gh.login + '/'
  let target = row.fork || 'flowx-marketplace'
  const get = () => gh.request(own + target, undefined, undefined, true)
  let result = await get()
  if (!row.fork && result && result.parent?.full_name !== marketplaceSlug) {
    target = 'flowx-marketplace-fork'
    result = await get()
  }
  if (!result && !row.fork) {
    const created = await gh.request(repo + '/forks', { name: target, default_branch_only: true })
    if (created.owner.id !== gh.id || !/^[\w.-]+$/.test(created.name)) invalid('GitHub 返回的 Fork 无效')
    target = created.name
    row.fork = target
    save()
  }
  for (let i = 0; i < 10; i++) {
    result ??= await get()
    if (result && (result.owner.id !== gh.id || result.parent?.full_name !== marketplaceSlug)) {
      invalid('同名仓库不属于默认市场的 Fork，请先在 GitHub 检查')
    }
    if (result && await gh.request(own + target + '/git/ref/heads/main', undefined, undefined, true)) {
      row.fork = target
      save()
      return own + target
    }
    await delay(1500, undefined, { signal })
  }
  invalid('Fork 尚未就绪，请稍后继续提交')
}

function verifyPull(pr: any, row: Submission) {
  if (pr.user.id !== row.author || pr.head.ref !== row.branch || pr.base.ref !== 'main' ||
      pr.base.repo.full_name !== marketplaceSlug || ((pr.state === 'open' || pr.head.repo) && pr.head.repo?.owner.id !== row.author)) {
    stale('PR 的作者、分支或目标已更改，请前往 GitHub 核对')
  }
}

export async function publish(gh: GitHubSession, row: Submission, proposal: Proposal | Removal,
  save: () => void, signal: AbortSignal) {
  if (row.author !== gh.id || proposal.entry.maintainers[0] !== gh.id ||
      proposal.entry.name !== row.name || proposal.entry.version !== row.version || proposal.prefix !== row.name + '/' ||
      !!row.delist !== ('archive' in proposal) || ('snapshot' in proposal && proposal.snapshot.name !== row.name)) stale()
  const checkBase = async () => {
    if ((await gh.request(repo + '/git/ref/heads/main')).object.sha !== proposal.base) stale()
  }
  await checkBase()
  const mark = (detail: string) => { row.detail = detail; save() }
  const pulls = repo + '/pulls'
  const head = gh.login + ':' + row.branch
  // Look up a lost create response before issuing any new write.
  const existing = await findPull(gh, row)
  if (existing) {
    verifyPull(existing, row)
    row.number = existing.number
    if (existing.state !== 'open') stale('该 PR 已结束，请刷新投稿记录')
  }
  mark('正在检查或创建 GitHub Fork')
  const target = await fork(gh, row, save, signal)
  const ref = '/heads/' + row.branch
  const git = target + '/git'
  const current = (await gh.request(git + '/ref' + ref, undefined, undefined, true))?.object.sha
  if (current && current === row.pendingHead) row.head = current
  if (current !== row.head || (existing && existing.head.sha !== current)) stale('投稿分支已被其他人修改，请在 GitHub 核对，Flowx 不会强制覆盖')
  mark(row.delist ? '正在提交下架申请' : '正在提交插件文件')
  const tree: object[] = []
  if ('archive' in proposal) {
    tree.push({ ...proposal.archive, type: 'blob', mode: '100644' })
    for (const change of proposal.changes) {
      tree.push({ path: proposal.prefix + change.path, type: 'blob', mode: change.mode, sha: null })
    }
  } else {
    const files = new Map(proposal.snapshot.files.map(f => [f.path, f.data]))
    for (const change of proposal.changes) {
      if (change.action === '保留') continue
      const item = { path: proposal.prefix + change.path, type: 'blob', mode: change.mode }
      const data = files.get(change.path)
      if (!data || blobId(data) !== change.sha) stale()
      if (Buffer.from(data.toString()).equals(data) && !data.includes(0)) {
        tree.push({ ...item, content: data.toString() })
      } else {
        const result = await gh.request(git + '/blobs', { content: data.toString('base64'), encoding: 'base64' })
        tree.push({ ...item, sha: result.sha })
      }
    }
  }
  const next = await gh.request(git + '/trees', { base_tree: proposal.tree, tree })
  const previous = current && await gh.request(git + '/commits/' + current)
  if (!previous || previous.tree.sha !== next.sha) {
    // Rebuild from the reviewed official tree, retaining both histories on a resync.
    const parents = current ? [current, proposal.base] : [proposal.base]
    const commit = await gh.request(git + '/commits', { message: proposal.title, tree: next.sha, parents })
    row.pendingHead = commit.sha
    save()
    await checkBase()
    if (current) await gh.request(git + '/refs' + ref, { sha: commit.sha, force: false }, 'PATCH')
    else await gh.request(git + '/refs', { ref: 'refs' + ref, sha: commit.sha })
    row.head = commit.sha
  }
  await checkBase()
  delete row.pendingHead
  mark(row.number ? '正在更新原 PR' : '正在创建 PR')
  const description = { title: proposal.title, body: proposal.body }
  const pr = row.number ? await gh.request(pulls + '/' + row.number, description, 'PATCH')
    : await gh.request(pulls, { ...description, head, base: 'main', ...(target !== repo && { maintainer_can_modify: false }) })
  verifyPull(pr, row)
  if (pr.head.sha !== row.head) stale('投稿分支已发生变化，请在 GitHub 核对')
  row.number = pr.number
  row.status = 'checking'
  mark('等待 GitHub 检查')
}

async function findPull(gh: GitHubSession, row: Submission) {
  if (row.number) return gh.request(repo + '/pulls/' + row.number)
  const head = encodeURIComponent(gh.login + ':' + row.branch)
  const pulls = await gh.request(repo + '/pulls?state=all&base=main&head=' + head)
  if (!Array.isArray(pulls) || (pulls.length && !pulls[0])) stale('无法核实原分支的 PR，请刷新后重试')
  return pulls[0]
}

export async function canReplaceFailed(gh: GitHubSession, row: Submission) {
  if (row.number || !['failed', 'submitting'].includes(row.status)) return false
  // Only called under the per-plugin lock. A stored "submitting" row was interrupted.
  // A branch may have an open PR even if the create response never reached us.
  return !await findPull(gh, row)
}

export async function review(gh: GitHubSession, row: Submission) {
  const pr = await findPull(gh, row)
  if (!pr) return
  verifyPull(pr, row)
  row.number = pr.number
  const path = repo + '/pulls/' + row.number
  if (pr.head.sha !== row.head && pr.head.sha !== row.pendingHead && pr.state === 'open') {
    row.status = 'conflict'
    row.detail = '投稿分支已在 GitHub 修改，请前往 PR 核对'
    return
  }
  // The list endpoint used to recover a lost create response only includes merged_at.
  if (pr.merged || pr.merged_at) { row.status = 'merged'; row.detail = '已合并，等待默认市场同步'; return }
  if (pr.state === 'closed') { row.status = 'closed'; row.detail = 'PR 已关闭，未合并'; return }
  if (pr.mergeable === false) { row.status = 'conflict'; row.detail = '请从最新市场重新预览并更新原 PR'; return }
  const [reviews, checks] = await Promise.all([
    gh.request(path + '/reviews?per_page=100'),
    gh.request(repo + '/commits/' + pr.head.sha + '/check-runs?per_page=100'),
  ])
  const decisions = new Map<number, any>()
  for (const review of reviews) {
    if (['CHANGES_REQUESTED', 'APPROVED', 'DISMISSED'].includes(review.state)) decisions.set(review.user.id, review)
  }
  const revision = [...decisions.values()].find(r => r.state === 'CHANGES_REQUESTED')
  const runs: { status: string; conclusion: string; name: string }[] = checks.check_runs
  const failed = runs.find(r => r.status === 'completed' && !['success', 'skipped', 'neutral'].includes(r.conclusion))
  if (revision || failed) {
    row.status = 'changes'
    row.detail = revision ? '@' + revision.user.login + ' · ' + (revision.body || '请查看 PR 中的修改意见').slice(0, 1000)
      : '检查未通过 · ' + failed!.name
  } else if (runs.some(r => r.status !== 'completed')) {
    row.status = 'checking'
    row.detail = 'GitHub 正在检查'
  } else {
    row.status = 'review'
    row.detail = runs.length ? '检查已通过，等待维护者审核' : '等待检查和审核'
  }
}
