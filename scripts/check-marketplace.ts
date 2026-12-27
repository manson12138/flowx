import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { defaultRepository, parseIndex } from '../packages/marketplace/src/catalog.ts'
import { indexPath } from '../packages/marketplace/src/github.ts'
import { inspectFiles, publication, syntaxCheck } from '../packages/marketplace/src/publication.ts'

// Run only code from the base checkout. Read proposed files as Git blobs, never as a workspace.
export async function checkSubmission(cwd: string, base: string, head: string, author: number) {
  if (![base, head].every(value => /^[a-f0-9]{40}$/.test(value)) || !Number.isSafeInteger(author) || author <= 0) {
    throw new Error('Missing pull request identity or revision')
  }
  const git = (...args: string[]) => execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd, maxBuffer: 17 * 1024 * 1024,
  })
  const changed = git('diff', '--no-renames', '--name-only', '-z', base, head).toString().split('\0').filter(Boolean)
  const root = defaultRepository.dir + '/'
  if (!changed.some(path => path.startsWith(root))) return
  if (!changed.includes(indexPath) || !git('ls-tree', head, indexPath).toString().startsWith('100644 blob ')) {
    throw new Error('投稿必须包含普通索引文件')
  }
  const before = git('show', base + ':' + indexPath).toString()
  const after = git('show', head + ':' + indexPath).toString()
  const old = parseIndex(before)
  const updates = parseIndex(after).filter(item => !old.some(p => p.name === item.name && p.version === item.version))
  if (updates.length !== 1) throw new Error('每次投稿须新增或升级一个插件')
  const item = updates[0]
  const prefix = root + item.name + '/'
  if (changed.some(path => path !== indexPath && !path.startsWith(prefix))) throw new Error('投稿修改了其他目录')
  if (!old.some(p => p.name === item.name) && git('ls-tree', base, root + item.name).length) throw new Error('目录已被占用')
  const entries = git('ls-tree', '-rzl', head, '--', prefix).toString().split('\0').filter(Boolean)
  let size = 0
  if (entries.length > 4000) throw new Error('文件数超过上限')
  const files = entries.map(line => {
    const match = /^100(?:644|755) blob ([a-f0-9]{40}) +(\d+)\t(.+)$/.exec(line)
    if (!match || !match[3].startsWith(prefix)) throw new Error('不能包含链接、子模块或特殊文件')
    if ((size += Number(match[2])) > 16 * 1024 * 1024) throw new Error('插件大小超过上限')
    return { path: match[3].slice(prefix.length), data: git('cat-file', 'blob', match[1]) }
  })
  const snapshot = inspectFiles(files, readdirSync(cwd + '/plugins'), true)
  if (snapshot.name !== item.name) throw new Error('清单名称与市场索引不一致')
  const expected = publication(before, author, snapshot, {
    title: item.title || '', description: item.description, types: item.types || [],
    image: item.image?.slice(item.name.length + 1) || '', notes: '',
  })
  if (expected.index !== after) throw new Error('索引与清单、维护者或允许修改的字段不一致')
  await syntaxCheck(snapshot)
}

if (import.meta.main) {
  const { BASE_SHA, MERGE_SHA, AUTHOR_ID } = process.env
  await checkSubmission(process.cwd(), BASE_SHA || '', MERGE_SHA || '', Number(AUTHOR_ID))
}
