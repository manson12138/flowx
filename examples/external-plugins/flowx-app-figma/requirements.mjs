import { open, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { constants } from 'node:fs'
import { extname, isAbsolute, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { CaptureError, design, identity } from './client.modules/design.js'

const readArchive = promisify(execFile)
const limit = 8 * 1024 * 1024
const formats = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json', '.docx'])

// 只读正文和 Word 超链接关系，不展开归档、不请求文档中嵌入的资源。
async function readDocument(path, signal) {
  const format = extname(path).toLowerCase()
  if (!isAbsolute(path) || !formats.has(format)) throw new CaptureError('DOCUMENT')
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > limit) throw new CaptureError('DOCUMENT')
      if (format === '.docx') {
        const { stdout } = await readArchive('/usr/bin/unzip', ['-p', path, 'word/document.xml'],
          { maxBuffer:limit, timeout:8000, signal })
        // 纯文本链接不需要关系文件。只允许该可选条目缺失，其他解压错误仍须报错。
        const remaining = limit - Buffer.byteLength(stdout)
        try {
          const links = await readArchive('/usr/bin/unzip', ['-p', path, 'word/_rels/document.xml.rels'],
            { maxBuffer:Math.max(1, remaining), timeout:8000, signal })
          if (Buffer.byteLength(links.stdout) > remaining) throw new CaptureError('DOCUMENT')
          return stdout + '\n' + links.stdout
        } catch (error) {
          if (error.code !== 11) throw error
          signal.throwIfAborted()
          return stdout
        }
      }
      return await file.readFile({ encoding: 'utf8', signal })
    } finally {
      await file.close()
    }
  } catch {
    signal.throwIfAborted()
    throw new CaptureError('DOCUMENT')
  }
}

// 拖入的文件不信任原路径。只向私有临时目录写入受限内容，读取后立即释放。
async function uploaded(file, signal) {
  const suffix = typeof file?.name === 'string' && extname(file.name).toLowerCase()
  if (!formats.has(suffix) || typeof file.bytes !== 'string' || file.bytes.length > Math.ceil(limit / 3) * 4) {
    throw new CaptureError('DOCUMENT')
  }
  const content = Buffer.from(file.bytes, 'base64')
  if (!content.length || content.length > limit) throw new CaptureError('DOCUMENT')
  if (suffix !== '.docx') return content.toString('utf8')
  const dir = await mkdtemp(join(tmpdir(), 'design-document-'))
  try {
    const path = join(dir, 'document.docx')
    await writeFile(path, content, { flag:'wx', mode:0o600, signal })
    return await readDocument(path, signal)
  } finally { await rm(dir, { recursive:true, force:true }) }
}

// 文件链接单独留给人工补选。工作流沿用 skipped 统计，绝不猜测首个画板。
export async function requirements(input, signal) {
  const { text = '', path = '', file } = input ?? {}
  if (typeof text !== 'string' || typeof path !== 'string' || Buffer.byteLength(text) > limit ||
      [text.trim(),path.trim(),file].filter(Boolean).length > 1) throw new CaptureError('DOCUMENT')
  signal.throwIfAborted()
  const body = (file ? await uploaded(file, signal) : path.trim() ? await readDocument(path.trim(), signal) : text)
    .replaceAll('&amp;', '&').replace(/\\([.:?&=\/])/g, '$1')
  const links = new Map()
  const files = new Set()
  let skipped = 0
  const pattern = /https:\/\/(?:www\.)?figma\.com\/(?:design|file)\/[^\s<>"'，。；、【】（）\[\]`]+/gi
  for (const [match] of body.matchAll(pattern)) {
    try {
      const target = design(match.replace(/[),.。!]+$/, ''))
      if (target.nodeId) links.set(identity(target.url), target.url)
      else { files.add(target.url); skipped++ }
    } catch {
      skipped++
    }
  }
  if (!links.size && !files.size) throw new CaptureError(skipped ? 'LINK' : 'NO_LINKS')
  return { urls:[...links.values()], files:[...files], skipped }
}
