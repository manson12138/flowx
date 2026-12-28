import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { probePlugin, validatePluginDirectory } from '@flowx/host'
import { isNewer, MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES, registrations, validVersion } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { parseIndex, type Listing } from './catalog.ts'
import { imageTypes } from './repository.ts'

export type File = { path: string; data: Buffer }
export type Metadata = { title: string; description: string; types: string[]; image: string; notes: string; platforms?: string[] }

export function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_PUBLICATION', message)
}

const excluded = /^(?:node_modules|coverage|logs?|cache|data|__pycache__)$|\.(?:log|sqlite3?|db(?:-wal|-shm)?)$/i
const sensitive = /^(?:\.env(?:\..*)?|credentials(?:\.json)?|id_(?:rsa|ed25519)|.*\.(?:key|pem|p12|pfx))$/i
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[\w-]{28,}|github_pat_\w{40,}|sk-[\w-]{28,}|AKIA[A-Z0-9]{16})\b|(?:password|api[_-]?key|(?:access|refresh)[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\s]{16,}["']/i
// Public prose may include pasted configuration or HTTP headers without string quotes.
const pastedSecret = /(?:(?:password|api[_-]?key|(?:access|refresh)[_-]?token|client[_-]?secret)["']?\s*[:=]\s*|authorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[^\s"'<>]{16,}/i

function accept(part: string) {
  if (sensitive.test(part)) invalid('请先移除可能含凭据的文件：' + part)
  return !part.startsWith('.') && !excluded.test(part)
}

export function readSource(dir: string) {
  const files: File[] = []
  let size = 0
  function visit(root: string, prefix: string) {
    if (!lstatSync(root).isDirectory()) invalid('必须选择普通插件文件夹')
    for (const name of readdirSync(root).sort()) {
      if (!accept(name)) continue
      const path = prefix + name
      const file = join(root, name)
      const stat = lstatSync(file)
      if (stat.isDirectory()) visit(file, path + '/')
      else {
        if (!stat.isFile()) invalid('不能提交链接或特殊文件：' + path)
        if ((size += stat.size) > MAX_UPLOAD_BYTES || files.length >= MAX_UPLOAD_FILES) invalid('插件限 4000 个文件、32 MiB')
        files.push({ path, data: readFileSync(file) })
      }
    }
  }
  visit(dir, '')
  return files
}

export function metadata(input: Partial<Metadata>): Metadata {
  function field(value: unknown, length: number) {
    if (value == null) return ''
    if (typeof value !== 'string' || value.length > length || value.includes('\0')) invalid('请检查投稿文案长度和格式')
    if (secret.test(value) || pastedSecret.test(value)) invalid('投稿文案中可能包含凭据，请检查')
    return value.trim()
  }
  if (input.types && (!Array.isArray(input.types) || input.types.length > 12)) invalid('请填写有效的分类')
  return {
    title: field(input.title, 80), description: field(input.description, 500), image: field(input.image, 400),
    notes: field(input.notes, 5000), types: [...new Set((input.types || []).map(t => field(t, 32)).filter(Boolean))],
  }
}

// Never import a submitted entry point. Validate the exact bytes that will be published.
export function inspectFiles(input: File[], systems: string[], strict = false) {
  const root = mkdtempSync(join(tmpdir(), 'flowx-review-'))
  const files: File[] = []
  const seen = new Set<string>()
  let size = 0
  try {
    for (const file of input) {
      const { path, data } = file
      const parts = path.split('/')
      if (path.length > 400 || /[\x00-\x1f\\:]/.test(path) || parts.some(p => !p || p === '..' || p === '.')) invalid('无效的投稿路径')
      if (!parts.every(accept)) {
        if (strict) invalid('禁用的投稿文件：' + path)
        continue
      }
      const key = path.normalize().toLowerCase()
      if (seen.has(key)) invalid('文件名冲突：' + path)
      seen.add(key)
      if ((size += data.length) > MAX_UPLOAD_BYTES || files.length >= MAX_UPLOAD_FILES) invalid('插件限 4000 个文件、32 MiB')
      if (secret.test(data.toString())) invalid('文件中可能包含密钥，请检查：' + path)
      const dest = join(root, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data, { flag: 'wx' })
      files.push(file)
    }
    const manifest = validatePluginDirectory(root)
    const { name, version, description = '' } = manifest
    if (name.length > 100 || name.endsWith('.') || ['index.jsonl', 'listings'].includes(name.toLowerCase()) ||
        systems.some(id => id.toLowerCase() === name.toLowerCase())) invalid('名称不可用或与系统插件重名')
    if (version.length > 100 || !validVersion(version)) invalid('请在 plugin.json 填写有效的语义化版本')
    const raw = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'))
    for (const entry of [raw.entry, raw.client]) {
      if (entry !== undefined && !files.some(file => file.path === entry.replace(/^\.\//, ''))) invalid('入口文件必须位于投稿目录内')
    }
    const icons = files.filter(f => imageTypes.has(extname(f.path).toLowerCase()) && f.data.length <= 256 * 1024)
      .map(f => f.path)
    return { name, version, description, platforms: manifest.platforms, registrations: registrations(manifest), files, size, icons,
      warnings: files.some(f => /^readme\.md$/i.test(f.path)) ? [] : ['未提供 README.md'] }
  } catch (error) {
    if (error instanceof HttpError) throw error
    invalid('请检查 plugin.json、入口文件和文件夹结构')
  } finally { rmSync(root, { recursive: true, force: true }) }
}

export type Snapshot = ReturnType<typeof inspectFiles>
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const blobId = (bytes: Buffer) => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')

// Only the unique account recorded on the trusted base can issue a new release.
export function submissionAuthor(entry: Listing) {
  return entry.maintainers?.length === 1 ? entry.maintainers[0] : undefined
}

export function publication(before: string, author: number, snapshot: Snapshot, fields: Metadata, owner: string) {
  const { name, version, icons } = snapshot
  if (!Number.isSafeInteger(author) || author <= 0 || !owner) invalid('无法确认 GitHub 投稿账号')
  const list = parseIndex(before)
  const old = list.find(item => item.name === name)
  if (list.some(p => p.name !== name && [p.name, p.dir.split('/')[0]].some(v => v.toLowerCase() === name.toLowerCase()))) {
    invalid('市场已有同名插件或目录')
  }
  if (old && submissionAuthor(old) !== author) {
    throw new HttpError(403, 'PLUGIN_AUTHOR_MISMATCH', '只有首次投稿的 GitHub 账号可以升级此插件，请核对原投稿人')
  }
  if (old && (old.dir !== name || !old.version || !validVersion(old.version))) invalid('市场登记的目录或版本无效，无法升级')
  if (old && !isNewer(version, old.version || '')) invalid('更新版本必须高于市场版本 ' + old.version)
  const { title, description, types, image } = metadata(fields)
  if (!title || !description) invalid('请填写展示名称和简介')
  if (image && !icons.includes(image)) invalid('请选择插件目录内不超过 256 KiB 的有效图片')
  const entry = { name, title, version, description, dir: name, ...(image && { image: name + '/' + image }),
    ...(types.length && { types }), ...(snapshot.platforms && { platforms: snapshot.platforms }),
    ...(old?.banner && { banner: old.banner }), maintainers: [author], owner }
  const line = JSON.stringify(entry)
  const index = old ? before.split('\n').map(row => row.trim() && JSON.parse(row).name === name ? line : row).join('\n')
    : before + (before && !before.endsWith('\n') ? '\n' : '') + line + '\n'
  if (Buffer.byteLength(index) > 1024 * 1024) invalid('市场索引超过 1 MiB')
  parseIndex(index)
  return { index, entry, previous: old?.version || '' }
}

// Only presentation fields are suggestions. The source cannot grant ownership
// or nominate a plugin for a banner.
export function formDefaults(snapshot: Snapshot, old?: Listing) {
  const raw = JSON.parse(snapshot.files.find(file => file.path === 'plugin.json')!.data.toString())
  const card = raw.marketplace
  const { title, image, types } = metadata({ title: card?.title, image: card?.image, types: card?.types })
  const previous = old?.image?.startsWith(snapshot.name + '/') ? old.image.slice(snapshot.name.length + 1) : ''
  const icon = card ? image : previous
  return { title: title || old?.title || snapshot.name, types: card ? types : old?.types ?? [],
    image: snapshot.icons.includes(icon) ? icon : card && !image ? '' : undefined }
}

// Serialize once, after verifying the account and the original banner. Preview,
// syntax checks, confirmation and Git all use this exact copy.
export function submissionCopy(snapshot: Snapshot, entry: ReturnType<typeof publication>['entry']): Snapshot {
  const { title, description, image, types, platforms, banner, maintainers, owner } = entry
  const original = snapshot.files.find(file => file.path === 'plugin.json')!
  const raw = JSON.parse(original.data.toString())
  raw.description = description
  raw.platforms = platforms
  raw.marketplace = { title, image: image?.slice(snapshot.name.length + 1), types, banner, maintainers, owner }
  const content = JSON.stringify(raw, null, 2) + '\n'
  if (secret.test(content)) invalid('文件中可能包含密钥，请检查：plugin.json')
  const data = Buffer.from(content)
  const size = snapshot.size - original.data.length + data.length
  if (size > MAX_UPLOAD_BYTES) invalid('写入上架信息后插件超过 32 MiB')
  const files = snapshot.files.map(file => file === original ? { path: file.path, data } : file)
  return { ...snapshot, description, platforms, files, size }
}

export type TreeFile = { path: string; mode: string; sha: string; size: number }

// Compare with main, never with the fork or a previous revision of the PR.
export async function publicationFiles(snapshot: Snapshot, previous: string, tree: TreeFile[],
  read: (sha: string) => Buffer | Promise<Buffer>) {
  const { name, files } = snapshot
  const prefix = name + '/'
  const old = new Map<string, TreeFile>()
  for (const item of tree) {
    const dir = item.path.split('/')[0]
    if (dir.toLowerCase() !== name.toLowerCase()) continue
    if (!previous || dir !== name) invalid('该市场目录已存在，不能覆盖')
    if (item.mode === '040000') continue
    if (!item.path.startsWith(prefix) || !['100644', '100755'].includes(item.mode)) invalid('市场插件含有特殊文件')
    old.set(item.path.slice(prefix.length), item)
  }
  if (previous) {
    const manifest = old.get('plugin.json')
    if (!manifest || manifest.size > MAX_UPLOAD_BYTES) invalid('已上架插件目录不完整')
    const bytes = await read(manifest.sha)
    if (blobId(bytes) !== manifest.sha) invalid('市场原清单内容不完整')
    let original
    try { original = JSON.parse(bytes.toString()) } catch { invalid('市场原清单格式无效') }
    if (original?.name !== name || original.version !== previous) invalid('市场原清单与索引不一致，无法升级')
  }
  const changes = files.map(({ path, data }) => {
    const original = old.get(path)
    old.delete(path)
    const sha = blobId(data)
    return { path, sha, previousSha: original?.sha || '', previousSize: original?.size || 0,
      mode: original?.mode || '100644', size: data.length, action: !original ? '新增' : original.sha === sha ? '保留' : '修改' }
  })
  if (old.size) invalid('升级不能删除或重命名已上架文件，请补齐原文件：' + [...old.keys()].slice(0, 3).join('、'))
  return { prefix, changes }
}

export async function syntaxCheck(snapshot: Snapshot) {
  const root = mkdtempSync(join(tmpdir(), 'flowx-syntax-'))
  try {
    for (const { path, data } of snapshot.files) {
      const dest = join(root, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data, { flag: 'wx' })
    }
    const report = await probePlugin(root, 'check')
    if (!report.ok) invalid('入口语法或模块检查失败：' + report.error)
  } finally { rmSync(root, { recursive: true, force: true }) }
}
