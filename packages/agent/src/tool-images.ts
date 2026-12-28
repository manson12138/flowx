import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { BlobStore } from '@flowx/blobs'
import type { Item, ToolDetails } from './provider.ts'

interface ImageRef {
  id: string
  type: string
}

export type StoredDetails = Omit<ToolDetails, 'images'> & {
  images?: { files: ImageRef[]; omitted: number }
}

const maxBytes = 8 * 1024 * 1024
const signatures: Record<string, string> = {
  'image/png': '89504e470d0a1a0a',
  'image/jpeg': 'ffd8ff',
  'image/gif': '47494638',
  'image/webp': '52494646',
}

export function rasterType(bytes: Uint8Array) {
  const header = Buffer.from(bytes.subarray(0, 12))
  const hex = header.toString('hex')
  const type = Object.keys(signatures).find(type => hex.startsWith(signatures[type]))
  return type === 'image/webp' && header.toString('ascii', 8, 12) !== 'WEBP' ? undefined : type
}

// Only an explicit, successful image view identifies a local file. Neither
// request fields nor paths in arbitrary tool results can select one.
export async function viewedImage(item: Item | undefined, signal: AbortSignal) {
  if (item?.type !== 'activity' || item.tool || item.action?.type !== 'image' ||
      item.status !== 'completed' || item.exitCode || !isAbsolute(item.text)) return
  try {
    await using file = await open(item.text, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 12 || stat.size > maxBytes || signal.aborted) return
    // A file being written concurrently must not grow past the read budget.
    const bytes = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      if (signal.aborted) return
      const { bytesRead } = await file.read(bytes, offset, Math.min(bytes.length - offset, 256 * 1024))
      if (!bytesRead) return
      offset += bytesRead
    }
    const type = rasterType(bytes)
    if (type) return { type, bytes }
  } catch {
    // A temporary screenshot can disappear before the user expands the row.
  }
}

// Only accept inline raster output. Never resolve tool-provided URLs or file paths.
export function decodeImage(source: string) {
  if (source.length > Math.ceil(maxBytes / 3) * 4 + 32) return
  const match = /^(?:data:(image\/(?:png|jpeg|gif|webp));base64,)?([a-z0-9+/]+={0,2})$/i.exec(source)
  if (!match || match[2].length % 4 === 1) return
  const bytes = Buffer.from(match[2], 'base64')
  const type = rasterType(bytes)
  if (!type || bytes.length < 12 || bytes.length > maxBytes || (match[1] && match[1].toLowerCase() !== type)) return
  return { type, bytes }
}

export function storeDetails({ images, ...text }: ToolDetails, blobs?: BlobStore): StoredDetails {
  if (!images?.length) return text
  const files: ImageRef[] = []
  let remaining = 16 * 1024 * 1024
  if (blobs) {
    for (const source of images.slice(0, 6)) {
      const image = source && decodeImage(source)
      if (!image || image.bytes.length > remaining) continue
      try {
        const { id } = blobs.put(image.bytes)
        files.push({ id, type: image.type })
        remaining -= image.bytes.length
      } catch {
        // Failing to retain a screenshot must not interrupt the turn or lose its text.
      }
    }
  }
  return { ...text, images: { files, omitted: images.length - files.length } }
}
