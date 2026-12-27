import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { probePlugin, validatePluginDirectory } from '@flowx/host'
import { isNewer, MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES, registrations, validVersion } from '@flowx/plugin-manager'
import { HttpError } from '@flowx/server'
import { parseIndex } from './catalog.ts'
import { imageTypes } from './repository.ts'

export type File = { path: string; data: Buffer }
export type Metadata = { title: string; description: string; types: string[]; image: string; notes: string }

export function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_PUBLICATION', message)
}

const excluded = /^(?:node_modules|coverage|logs?|cache|data|__pycache__)$|\.(?:log|sqlite3?|db(?:-wal|-shm)?)$/i
const sensitive = /^(?:\.env(?:\..*)?|credentials(?:\.json)?|id_(?:rsa|ed25519)|.*\.(?:key|pem|p12|pfx))$/i
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[\w-]{28,}|github_pat_\w{40,}|sk-[\w-]{28,}|AKIA[A-Z0-9]{16})\b|(?:password|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\s]{16,}["']/i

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
        if ((size += stat.size) > MAX_UPLOAD_BYTES || files.length >= MAX_UPLOAD_FILES) invalid('插件限 4000 个文件、16 MiB')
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
    if (secret.test(value)) invalid('投稿文案中可能包含凭据，请检查')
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
      if ((size += data.length) > MAX_UPLOAD_BYTES || files.length >= MAX_UPLOAD_FILES) invalid('插件限 4000 个文件、16 MiB')
      if (secret.test(data.toString())) invalid('文件中可能包含密钥，请检查：' + path)
      const dest = join(root, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data, { flag: 'wx' })
      files.push(file)
    }
    const manifest = validatePluginDirectory(root)
    const { name, version, description = '' } = manifest
    if (name.length > 100 || name.endsWith('.') || name.toLowerCase() === 'index.jsonl' ||
        systems.some(id => id.toLowerCase() === name.toLowerCase())) invalid('名称不可用或与系统插件重名')
    if (version.length > 100 || !validVersion(version)) invalid('请在 plugin.json 填写有效的语义化版本')
    const raw = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'))
    for (const entry of [raw.entry, raw.client]) {
      if (entry !== undefined && !files.some(file => file.path === entry.replace(/^\.\//, ''))) invalid('入口文件必须位于投稿目录内')
    }
    const icons = files.filter(f => imageTypes.has(extname(f.path).toLowerCase()) && f.data.length <= 256 * 1024)
      .map(f => f.path)
    return { name, version, description, registrations: registrations(manifest), files, size, icons,
      warnings: files.some(f => /^readme\.md$/i.test(f.path)) ? [] : ['未提供 README.md'] }
  } catch (error) {
    if (error instanceof HttpError) throw error
    invalid('请检查 plugin.json、入口文件和文件夹结构')
  } finally { rmSync(root, { recursive: true, force: true }) }
}

export type Snapshot = ReturnType<typeof inspectFiles>
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const blobId = (bytes: Buffer) => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')

export function publication(before: string, author: number, snapshot: Snapshot, fields: Metadata) {
  const { name, version, icons } = snapshot
  const list = parseIndex(before)
  const old = list.find(item => item.name === name)
  if (list.some(p => p.name !== name && [p.name, p.dir.split('/')[0]].some(v => v.toLowerCase() === name.toLowerCase()))) {
    invalid('市场已有同名插件或目录')
  }
  if (old && (!old.maintainers?.includes(author) || old.dir !== name)) invalid('当前 GitHub 账号不是该插件的登记维护者')
  if (old && !isNewer(version, old.version || '')) invalid('更新版本必须高于市场版本 ' + old.version)
  const { title, description, types, image } = metadata(fields)
  if (!title || !description) invalid('请填写展示名称和简介')
  if (image && !icons.includes(image)) invalid('请选择插件目录内不超过 256 KiB 的有效图片')
  const entry = { name, title, version, description, dir: name, ...(image && { image: name + '/' + image }),
    ...(types.length && { types }), ...(old?.banner && { banner: old.banner }), maintainers: old?.maintainers || [author] }
  const line = JSON.stringify(entry)
  const index = old ? before.split('\n').map(row => row.trim() && JSON.parse(row).name === name ? line : row).join('\n')
    : before + (before && !before.endsWith('\n') ? '\n' : '') + line + '\n'
  if (Buffer.byteLength(index) > 1024 * 1024) invalid('市场索引超过 1 MiB')
  parseIndex(index)
  return { index, entry, previous: old?.version || '' }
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
