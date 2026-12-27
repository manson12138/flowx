import { isNewer, MAX_UPLOAD_BYTES, validVersion } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { parseIndex } from './catalog.ts'
import { blobId, invalid, metadata, submissionAuthor, type TreeFile } from './publication.ts'

export const categories = ['停止维护', '功能迁移', '安全风险', '版权或合规', '其他']
export type Delisting = { category: string; reason: string }
export type DelistInput = Delisting & { name: string; version: string }
type Read = (sha: string) => Promise<Buffer>

function archivePath(name: string) { return '.delisted/' + name + '.json' }

// A deleted plugin must not become a new name that another account can claim.
export async function checkReservation(name: string, version: string, author: number, tree: TreeFile[], read: Read) {
  const path = archivePath(name)
  const archive = tree.find(f => f.path.toLowerCase() === path.toLowerCase())
  if (!archive) return
  if (archive.path !== path || archive.mode !== '100644' || archive.size > 8192) invalid('此名称已由下架插件保留')
  const bytes = await read(archive.sha)
  if (blobId(bytes) !== archive.sha) invalid('无法核实原插件归属')
  let record
  try { record = JSON.parse(bytes.toString()) } catch { invalid('下架记录异常') }
  if (record?.name !== name || record.author !== author) {
    throw new HttpError(403, 'PLUGIN_AUTHOR_MISMATCH', '只有原投稿人可以重新上架此插件')
  }
  if (typeof record.version !== 'string' || !validVersion(record.version) || !isNewer(version, record.version)) {
    invalid('重新上架时版本必须高于下架版本')
  }
}

export async function delisting(before: string, author: number, input: DelistInput, tree: TreeFile[], read: Read) {
  const { name, version, category } = input
  const listings = parseIndex(before)
  const old = listings.find(item => item.name === name)
  if (!old) invalid('默认市场未收录该插件或已下架')
  if (!Number.isSafeInteger(author) || author <= 0 || submissionAuthor(old) !== author) {
    throw new HttpError(403, 'PLUGIN_AUTHOR_MISMATCH', '只有首次投稿的 GitHub 账号可以申请下架')
  }
  if (old.dir !== name || !old.version || !validVersion(old.version) || version !== old.version) {
    invalid('市场版本或目录已变化，请刷新后重新核对')
  }
  const prefix = name + '/'
  if (listings.some(p => p !== old && [p.name, p.dir.split('/')[0]].some(v => v.toLowerCase() === name.toLowerCase()))) {
    invalid('市场目录与其他插件冲突')
  }
  if (!categories.includes(category)) invalid('请选择下架原因')
  const reason = metadata({ notes: input.reason }).notes
  const chars = reason.match(/[\p{L}\p{N}]/gu) || []
  if (chars.length < 10 || new Set(chars).size < 4 || [...reason].length > 500 || /[\p{Cc}\p{Cf}]/u.test(reason.replace(/\n/g, ''))) {
    invalid('请具体说明下架原因和对用户的影响，至少 10 个文字或数字，最多 500 字')
  }
  const folder = tree.find(f => f.path === name && f.mode === '040000')
  if (!folder || !/^[0-9a-f]{40}$/.test(folder.sha)) invalid('无法核实市场插件目录')
  const changes = tree.filter(f => f.path.startsWith(prefix) && f.mode !== '040000').map(file => {
    if (!['100644', '100755'].includes(file.mode)) invalid('市场插件含有特殊文件')
    return { path: file.path.slice(prefix.length), mode: file.mode, previousSha: file.sha, size: file.size, action: '删除' }
  })
  const manifest = changes.find(f => f.path === 'plugin.json')
  if (!manifest || manifest.size > MAX_UPLOAD_BYTES) invalid('市场原清单不可用')
  const bytes = await read(manifest.previousSha)
  let raw
  try { raw = JSON.parse(bytes.toString()) } catch { invalid('市场原清单无效') }
  if (blobId(bytes) !== manifest.previousSha || raw?.name !== name || raw.version !== version) invalid('市场原清单与索引不一致')
  await checkReservation(name, version, author, tree, read)
  const index = before.split('\n').filter(line => !line.trim() || JSON.parse(line).name !== name).join('\n')
  const record = { name, version, author, tree: folder.sha, category, reason }
  const archive = { path: archivePath(name), content: JSON.stringify(record) + '\n' }
  return { index, prefix, changes, archive, entry: { ...old, version, title: old.title || name, maintainers: [author] },
    delist: { category, reason } }
}
