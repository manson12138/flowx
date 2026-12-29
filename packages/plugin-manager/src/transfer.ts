import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { validatePluginDirectory } from '@flowx/host'
import { HttpError, objectBody } from '@flowx/server'

export const MAX_UPLOAD_FILES = 4000
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024
// Base64 expands bytes by 4/3. Allow extra space for JSON, paths and submission metadata.
export const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_BYTES * 1.5

function uploadPath(value: unknown) {
  if (typeof value !== 'string') throw new HttpError(400, 'BAD_REQUEST', 'uploaded file path must be a string')
  const path = value.replaceAll('\\', '/').replace(/^(\.\/)+/, '')
  if (/^[A-Za-z]:/.test(path) || path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new HttpError(400, 'BAD_REQUEST', `invalid uploaded file path "${value}"`)
  }
  return path
}

export function parseUploadedFiles(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, 'BAD_REQUEST', 'files must be a non-empty array')
  if (raw.length > MAX_UPLOAD_FILES) throw new HttpError(400, 'BAD_REQUEST', `too many files (limit ${MAX_UPLOAD_FILES})`)
  let size = 0
  const files = raw.map(item => {
    const { path: source, contentBase64 } = objectBody(item, 'each uploaded file must be an object')
    const path = uploadPath(source)
    if (typeof contentBase64 !== 'string') throw new HttpError(400, 'BAD_REQUEST', `uploaded file "${path}" needs contentBase64`)
    const data = Buffer.from(contentBase64, 'base64')
    if (data.toString('base64') !== contentBase64) throw new HttpError(400, 'BAD_REQUEST', '无效的 Base64 文件内容：' + path)
    size += data.length
    if (size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'plugin upload is too large')
    return { path, data }
  })
  // With a trailing slash, duplicates and the first child of a file sort next to it.
  const sorted = files.map(file => file.path + '/').sort()
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startsWith(sorted[i - 1])) throw new HttpError(400, 'BAD_REQUEST', '文件路径冲突：' + sorted[i - 1].slice(0, -1))
  }
  // Folder pickers include the selected directory. Remove only a shared prefix.
  const manifest = files.filter(file => file.path === 'plugin.json' || file.path.endsWith('/plugin.json'))
    .sort((a, b) => a.path.length - b.path.length)[0]
  const prefix = manifest?.path.slice(0, -'plugin.json'.length)
  if (prefix && files.every(file => file.path.startsWith(prefix))) {
    for (const file of files) file.path = uploadPath(file.path.slice(prefix.length))
  }
  return files
}

// Only for a fresh staging directory. Never merge into existing plugin files.
export function stageFile(root: string, { path, data }: { path: string; data: Buffer }) {
  const target = resolve(root, path)
  const rel = relative(root, target)
  if (!rel || isAbsolute(rel) || rel.split(sep)[0] === '..') throw new HttpError(400, 'BAD_REQUEST', '无效的文件路径 ' + path)
  try {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data, { flag: 'wx' })
  } catch (error) {
    // Volume-specific collisions (e.g. case folding) can survive path validation.
    if (!['EEXIST', 'ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    throw new HttpError(400, 'BAD_REQUEST', '文件路径冲突：' + path)
  }
}

export function* pluginFiles(dir: string, accept = (name: string) => !name.startsWith('.')) {
  let size = 0, count = 0
  function* visit(folder: string, prefix: string): Generator<{ path: string; data: Buffer }> {
    if (!lstatSync(folder).isDirectory()) throw new Error('必须选择普通插件文件夹')
    for (const name of readdirSync(folder).sort()) {
      if (!accept(name)) continue
      const path = prefix + name
      const file = join(folder, name)
      const stat = lstatSync(file)
      if (stat.isDirectory()) yield* visit(file, path + '/')
      else {
        if (!stat.isFile() || path.includes('\\')) throw new Error('不支持链接或特殊文件 ' + path)
        if (++count > MAX_UPLOAD_FILES || (size += stat.size) > MAX_UPLOAD_BYTES) throw new Error('单个插件限 4000 个文件、32 MiB')
        yield { path, data: readFileSync(file) }
      }
    }
  }
  yield* visit(dir, '')
}

export function packPlugin(name: string, dir: string) {
  try {
    const files = Array.from(pluginFiles(dir), ({ path, data }) => ({ path, contentBase64: data.toString('base64') }))
    const manifest = validatePluginDirectory(dir)
    if (manifest.name !== name) throw new Error('插件名称已变化')
    for (const entry of [manifest.entry, manifest.client]) {
      if (entry && !files.some(file => file.path === relative(dir, entry).split(sep).join('/'))) {
        throw new Error('入口文件不在导出范围内')
      }
    }
    return { name, version: manifest.version, files }
  } catch (error) {
    throw new HttpError(400, 'PLUGIN_EXPORT_FAILED', '无法导出插件 ' + name + '：' + (error as Error).message)
  }
}
