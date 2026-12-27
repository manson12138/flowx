import { isUtf8 } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES } from '../packages/plugin-manager/src/transfer.ts'
import { defaultRepository, parseIndex } from '../packages/marketplace/src/catalog.ts'
import { indexPath } from '../packages/marketplace/src/github.ts'
import { inspectFiles, publication, publicationFiles, syntaxCheck } from '../packages/marketplace/src/publication.ts'

type PullSource = { owner: number; sender: number; branch: string }

// Run only code from the base checkout. Read proposed files as Git blobs, never as a workspace.
export async function checkSubmission(cwd: string, base: string, head: string, author: number, source?: PullSource) {
  if (![base, head].every(value => /^[a-f0-9]{40}$/.test(value)) || !Number.isSafeInteger(author) || author <= 0) {
    throw new Error('Missing pull request identity or revision')
  }
  const git = (...args: string[]) => execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd, maxBuffer: 17 * 1024 * 1024,
  })
  function text(data: Buffer) {
    if (!isUtf8(data)) throw new Error('文件名和市场索引必须使用 UTF-8')
    return data.toString()
  }
  const changed = text(git('diff', '--no-renames', '--ignore-submodules=none', '--name-only', '-z', base, head)).split('\0').filter(Boolean)
  const root = defaultRepository.dir + '/'
  if (!source?.branch.startsWith('marketplace/') && !changed.some(path => path.startsWith(root) || path === defaultRepository.dir)) return
  if (source && (source.owner !== author || source.sender !== author)) {
    throw new Error('投稿分支所有者、推送人和 PR 作者必须为同一 GitHub 账号')
  }
  if (!changed.includes(indexPath) || ![base, head].every(ref => git('ls-tree', ref, indexPath).toString().startsWith('100644 blob '))) {
    throw new Error('投稿必须包含普通索引文件')
  }
  const before = text(git('show', base + ':' + indexPath))
  const after = text(git('show', head + ':' + indexPath))
  const old = parseIndex(before)
  const updates = parseIndex(after).filter(item => !old.some(p => p.name === item.name && p.version === item.version))
  if (updates.length !== 1) throw new Error('每次投稿须新增或升级一个插件')
  const item = updates[0]
  const prefix = root + item.name + '/'
  if (changed.some(path => path !== indexPath && !path.startsWith(prefix))) throw new Error('投稿修改了其他目录')
  if (!changed.includes(prefix + 'plugin.json')) throw new Error('投稿必须同时新增或升级 plugin.json')
  function tree(ref: string, dir: string) {
    return text(git('ls-tree', '-rzl', ref, '--', dir)).split('\0').filter(Boolean).map(line => {
      const match = /^(\d{6}) (?:blob|commit) ([a-f0-9]{40}) +(\d+|-)\t(.+)$/s.exec(line)
      if (!match || !match[4].startsWith(dir)) throw new Error('无效的市场文件')
      return { mode: match[1], sha: match[2], size: Number(match[3]), path: match[4] }
    })
  }
  const read = (sha: string) => git('cat-file', 'blob', sha)
  const entries = tree(head, prefix)
  let size = 0
  if (entries.length > MAX_UPLOAD_FILES) throw new Error('文件数超过上限')
  const files = entries.map(file => {
    if (!['100644', '100755'].includes(file.mode)) throw new Error('不能包含链接、子模块或特殊文件')
    if ((size += file.size) > MAX_UPLOAD_BYTES) throw new Error('插件大小超过上限')
    return { path: file.path.slice(prefix.length), data: read(file.sha) }
  })
  const snapshot = inspectFiles(files, readdirSync(cwd + '/plugins'), true)
  if (snapshot.name !== item.name) throw new Error('清单名称与市场索引不一致')
  const expected = publication(before, author, snapshot, {
    title: item.title || '', description: item.description, types: item.types || [],
    image: item.image?.slice(item.name.length + 1) || '', notes: '',
  })
  if (expected.index !== after) throw new Error('只能追加新插件索引或更新原投稿人的对应一行，禁止改动其他字段或维护者')
  const { changes } = await publicationFiles(snapshot, expected.previous, tree(base, root), read)
  for (const [i, change] of changes.entries()) {
    if (change.previousSha && change.mode !== entries[i].mode) throw new Error('禁止修改已有文件权限')
  }
  await syntaxCheck(snapshot)
}

if (import.meta.main) {
  const { BASE_SHA, MERGE_SHA, AUTHOR_ID, OWNER_ID, SENDER_ID, HEAD_REF } = process.env
  await checkSubmission(process.cwd(), BASE_SHA || '', MERGE_SHA || '', Number(AUTHOR_ID), {
    owner: Number(OWNER_ID), sender: Number(SENDER_ID), branch: HEAD_REF || '',
  })
}
