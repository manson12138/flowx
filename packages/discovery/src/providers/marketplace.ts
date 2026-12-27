import type { Context } from '@flowx/kernel'
import { readMetadata } from '../privacy.ts'
import type { SessionOptions } from '../types.ts'
import { page } from './helpers.ts'
import { development } from './plugins.ts'

export async function searchMarket(ctx: Context, query: string, offset: number, signal: AbortSignal) {
  if (!ctx.marketplaceSearch) throw new Error('Marketplace is unavailable')
  const { matches, ...state } = await ctx.marketplaceSearch(query, signal)
    .catch(() => { throw new Error('Marketplace search unavailable. Check the markets locally.') })
  const result = page(matches, offset, 10)
  if (!result.items.length) return { ...state, ...result }
  const local = new Map(readMetadata(() => development(ctx)?.catalog() ?? []).map(p => [p.name, p]))
  const items = result.items.map(({ repositoryId, name, title, description, version }) => {
    const current = local.get(name)
    return {
      repositoryId, name, title: title?.slice(0, 96), description: description.slice(0, 240),
      version: version?.slice(0, 64), installedVersion: current?.version,
      protectedSource: current?.source === 'installed' ? undefined : current?.source,
    }
  })
  return { ...state, ...result, items }
}

// Both the model and the chat see the same bounded, redacted listing fields.
// Repository URLs, paths, images and installation approvals stay out of the turn.
export function presentMarket(text: string, { present, scope }: SessionOptions) {
  if (!present) return
  const { items } = JSON.parse(text) as Awaited<ReturnType<typeof searchMarket>>
  for (const item of items) {
    present({ kind: 'marketplace', id: item.repositoryId + '/' + item.name,
      title: item.title || item.name, data: { ...item, canInstall: scope === 'manage' } })
  }
}
