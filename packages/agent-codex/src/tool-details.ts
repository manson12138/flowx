import type { ToolDetails } from '@flowx/agent'
import { redact, safeText } from '@flowx/discovery/privacy'
import type { Payload } from './rpc.ts'

const limit = 256 * 1024
const truncated = '… 内容过长，仅保留开头部分 …\n'
const media = '[已省略二进制内容]'

// Flowx and other MCP servers often return a JSON document in a text block.
// Parse it before redaction so even object-valued credential fields are hidden.
function parseDocument(value: unknown): unknown {
  if (typeof value === 'string' && /^\s*[\[{]/.test(value)) {
    try { return JSON.parse(value) } catch { /* Plain text starting with a bracket. */ }
  }
  return value
}

function omitMedia(text: string) {
  return text.replace(/data:[\w.+/;=-]*;base64,[a-z0-9+/=_-]+/gi, media)
}

function displayField(this: Payload, key: string, value: unknown): unknown {
  if (key === '_meta') return
  if (key === 'blob' || key === 'imageUrl' || key === 'audioUrl' ||
      (key === 'data' && ['image', 'audio'].includes(this.type))) return media
  if (typeof value === 'string') value = omitMedia(value)
  if (key === 'text' && ['text', 'inputText'].includes(this.type)) value = parseDocument(value)
  // Headers and environment variables may be represented as name/value pairs.
  if (key === 'value' && typeof this.name === 'string') return redact(this.name, value)
  return redact(key, value)
}

function display(value: unknown) {
  const parsed = parseDocument(value)
  try {
    const text = typeof parsed === 'string' ? safeText(omitMedia(parsed)) : JSON.stringify(parsed, displayField)
    return text.length > limit ? truncated + text.slice(0, limit - truncated.length) : text
  } catch {
    return '[内容嵌套过深，无法显示]'
  }
}

function imageSource(part: Payload) {
  if (part.type === 'inputImage') {
    return typeof part.imageUrl === 'string' && part.imageUrl.startsWith('data:image/') ? part.imageUrl : null
  }
  if (typeof part.data !== 'string' || !/^image\/(png|jpeg|webp|gif)$/i.test(part.mimeType)) return null
  return 'data:' + part.mimeType + ';base64,' + part.data
}

function output(item: Payload, images: (string | null)[]) {
  let content = item.result?.content ?? item.contentItems
  if (Array.isArray(content)) {
    content = content.filter(part => {
      if (part?.type !== 'image' && part?.type !== 'inputImage') return true
      images.push(imageSource(part))
      return false
    })
    if (!content.length && images.length) content = undefined
  }
  const structured = item.result?.structuredContent
  if (item.error?.message) return { error: item.error.message, content, structuredContent: structured }
  if (structured != null) return content?.length ? { content, structuredContent: structured } : structured
  if (Array.isArray(content) && content.length === 1 && typeof content[0]?.text === 'string'
      && ['text', 'inputText'].includes(content[0].type)) return content[0].text
  return content
}

// Partial notifications only update the fields actually provided by Codex.
export function toolDetails(item: Payload): ToolDetails | undefined {
  let args = item.arguments
  const images: (string | null)[] = []
  let result = output(item, images)
  if (item.type === 'collabAgentToolCall') {
    const { prompt, model, reasoningEffort, receiverThreadIds, agentsStates } = item
    if (prompt != null || receiverThreadIds?.length) args = { prompt, model, reasoningEffort, receiverThreadIds }
    result = agentsStates
  }
  if (args == null && result == null && !images.length) return
  const details: ToolDetails = {}
  if (args != null) details.arguments = display(args)
  if (result != null) details.result = display(result)
  if (images.length) details.images = images
  return details
}
