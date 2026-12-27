import { setTimeout as delay } from 'node:timers/promises'
import type { GitHubSession } from '@flowx/app-github'
import { HttpError } from '@flowx/server'
import { defaultRepository } from './catalog.ts'
import { blobId, digest, invalid, publication, type Metadata, type Snapshot } from './publication.ts'

const repo = 'repos/wwog/flowx'
const root = defaultRepository.dir + '/'
export const indexPath = root + 'index.jsonl'
type TreeItem = { path: string; type: string; mode: string; sha: string; size: number }
export type Submission = {
  id: string; author: number; name: string; version: string; fields: Metadata; source: string
  branch: string; fork?: string; number?: number; head?: string; pendingHead?: string
  status: 'submitting' | 'failed' | 'checking' | 'review' | 'changes' | 'conflict' | 'merged' | 'published' | 'closed'
  detail: string; created: number; updated: number
}

export function terminal(row: Submission) {
  return ['merged', 'published', 'closed'].includes(row.status)
}

function stale(message = '市场、账号或文件已经变化，请重新检查后提交'): never {
  throw new HttpError(409, 'SUBMISSION_CHANGED', message)
}

export async function prepare(gh: GitHubSession, snapshot: Snapshot, fields: Metadata, active?: Submission) {
  const { name, version, files, registrations } = snapshot
  // The tree endpoint can echo its input commit ID. base_tree needs the actual tree object ID.
  const commit = await gh.request(repo + '/commits/main?per_page=1')
  const base = commit.sha
  const treeId = commit.commit.tree.sha
  const result = await gh.request(repo + '/git/trees/' + treeId + '?recursive=1')
  if (result.truncated) invalid('GitHub 返回的仓库文件列表不完整')
  const tree: TreeItem[] = result.tree
  const indexFile = tree.find(f => f.path === indexPath)
  if (!indexFile || indexFile.mode !== '100644' || indexFile.size > 1024 * 1024) invalid('官方市场索引不可用')
  const blob = await gh.request(repo + '/git/blobs/' + indexFile.sha)
  const bytes = Buffer.from(blob.content, 'base64')
  if (blobId(bytes) !== indexFile.sha) invalid('市场索引内容不完整')
  const { index, entry, previous } = publication(bytes.toString(), gh.id, snapshot, fields)
  const prefix = root + name + '/'
  const old = new Map<string, TreeItem>()
  for (const f of tree) {
    if (!f.path.startsWith(root)) continue
    const dir = f.path.slice(root.length).split('/')[0]
    if (dir.toLowerCase() !== name.toLowerCase()) continue
    if (!previous || dir !== name) invalid('该市场目录已存在，不能覆盖')
    if (f.type === 'tree') continue
    if (!f.path.startsWith(prefix) || !['100644', '100755'].includes(f.mode)) invalid('市场插件含有特殊文件')
    old.set(f.path.slice(prefix.length), f)
  }
  if (previous && !old.has('plugin.json')) invalid('已上架插件目录不完整')
  const changes = files.map(({ path, data }) => {
    const original = old.get(path)
    old.delete(path)
    const sha = blobId(data)
    return { path, sha, previousSha: original?.sha || '', previousSize: original?.size || 0, mode: original?.mode || '100644', size: data.length,
      action: !original ? '新增' : original.sha === sha ? '保留' : '修改' }
  })
  for (const [path, file] of old) changes.push({ path, action: '删除', sha: file.sha, previousSha: file.sha, previousSize: file.size, size: file.size, mode: file.mode })
  const title = (previous ? '更新' : '新增') + '插件 · ' + entry.title + ' ' + version
  const summary = Object.entries(registrations).filter(([, v]) => v.length).map(([k, v]) => '- ' + k + ' · ' + v.length)
  const body = ['## ' + name + ' · ' + version, entry.description, fields.types.join('、'), '投稿人 @' + gh.login,
    '## 注册内容（静态检查）', summary.join('\n') || '未识别到注册项', '## 更新说明', fields.notes || title,
    '已通过本地清单、路径和市场索引检查。请人工核对代码与权限。'].filter(Boolean).join('\n\n')
  const fingerprint = digest([gh.id, gh.login, base, changes, entry, title, body, active?.id, active?.head, active?.pendingHead])
  return { base, tree: treeId, changes, prefix, index, entry, previous, title, body, fingerprint }
}

type Proposal = Awaited<ReturnType<typeof prepare>>

export async function filePreview(gh: GitHubSession, snapshot: Snapshot, proposal: Proposal, path: unknown) {
  const item = proposal.changes.find(change => change.path === path)
  if (!item) invalid('只能查看本次投稿中的文件')
  const limit = 512 * 1024
  const large = '文件超过 512 KiB，请在本机或 GitHub 查看'
  const text = (data: Buffer) => data.length > limit ? large :
    data.includes(0) || !Buffer.from(data.toString()).equals(data) ? '二进制文件' : data.toString()
  const local = snapshot.files.find(file => file.path === path)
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
  let target = row.fork || 'flowx'
  const get = () => gh.request(own + target, undefined, undefined, true)
  let result = await get()
  if (!row.fork && result && result.parent?.full_name !== 'wwog/flowx') {
    target = 'flowx-marketplace'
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
    if (result && (result.owner.id !== gh.id || result.parent?.full_name !== 'wwog/flowx')) {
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
      pr.base.repo.full_name !== 'wwog/flowx' || (pr.head.repo && pr.head.repo.owner.id !== row.author)) {
    stale('PR 的作者、分支或目标已更改，请前往 GitHub 核对')
  }
}

export async function publish(gh: GitHubSession, row: Submission, proposal: Proposal, snapshot: Snapshot,
  save: () => void, signal: AbortSignal) {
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
  mark('正在提交插件文件和市场索引')
  const files = new Map(snapshot.files.map(f => [f.path, f.data]))
  const tree: object[] = [{ path: indexPath, type: 'blob', mode: '100644', content: proposal.index }]
  for (const change of proposal.changes) {
    if (change.action === '保留') continue
    const item = { path: proposal.prefix + change.path, type: 'blob', mode: change.mode }
    const data = files.get(change.path)
    if (!data) tree.push({ ...item, sha: null })
    else if (Buffer.from(data.toString()).equals(data) && !data.includes(0)) {
      tree.push({ ...item, content: data.toString() })
    } else {
      const result = await gh.request(git + '/blobs', { content: data.toString('base64'), encoding: 'base64' })
      tree.push({ ...item, sha: result.sha })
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
    if ((await gh.request(repo + '/git/ref/heads/main')).object.sha !== proposal.base) stale()
    if (current) await gh.request(git + '/refs' + ref, { sha: commit.sha, force: false }, 'PATCH')
    else await gh.request(git + '/refs', { ref: 'refs' + ref, sha: commit.sha })
    row.head = commit.sha
  }
  delete row.pendingHead
  mark(row.number ? '正在更新原 PR' : '正在创建 PR')
  const description = { title: proposal.title, body: proposal.body }
  const pr = row.number ? await gh.request(pulls + '/' + row.number, description, 'PATCH')
    : await gh.request(pulls, { ...description, head, base: 'main' })
  verifyPull(pr, row)
  row.number = pr.number
  row.status = 'checking'
  mark('等待 GitHub 检查')
}

async function findPull(gh: GitHubSession, row: Submission) {
  if (row.number) return gh.request(repo + '/pulls/' + row.number)
  const head = encodeURIComponent(gh.login + ':' + row.branch)
  return (await gh.request(repo + '/pulls?state=all&base=main&head=' + head))[0]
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
