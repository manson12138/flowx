import type { Context } from '@flowx/kernel'
import { readMetadata, safeText } from '../privacy.ts'
import type { Action } from '../actions.ts'
import type { SessionOptions } from '../types.ts'
import { fields, id, page } from './helpers.ts'
import { development } from './plugins.ts'

export type Listings = Map<string, { revision: string; title?: string }>

export async function searchMarket(ctx: Context, query: string, offset: number, signal: AbortSignal, listings?: Listings) {
  if (!ctx.marketplaceSearch) throw new Error('Marketplace is unavailable')
  const { matches, ...state } = await ctx.marketplaceSearch(query, signal)
    .catch(() => { throw new Error('Marketplace search unavailable. Check the markets locally.') })
  const result = page(matches, offset, 10)
  if (!result.items.length) return { ...state, ...result }
  const local = new Map(readMetadata(() => development(ctx)?.catalog() ?? []).map(p => [p.name, p]))
  const items = result.items.map(({ repositoryId, revision, name, title, description, version, platforms, platformError }) => {
    const current = local.get(name)
    const key = repositoryId + '/' + name
    if (current || platformError) listings?.delete(key)
    else listings?.set(key, { revision, title: title?.slice(0, 96) })
    return {
      repositoryId, name, title: title?.slice(0, 96), description: description.slice(0, 240),
      version: version?.slice(0, 64), installedVersion: current?.version,
      ...(platforms && { platforms, platformError }),
      installedActive: current?.active, installedEnabled: current?.enabled,
      protectedSource: current?.source === 'installed' ? undefined : current?.source,
    }
  })
  return { ...state, ...result, items }
}

export const installId = 'action:marketplace.requestInstall'

export function marketInstall(ctx: Context, listings: Listings, options: SessionOptions): Action {
  return {
    id: installId, group: 'plugin', write: true,
    description: 'Install a plugin found by marketplace search in this turn under the current approval policy.',
    inputSchema: { type: 'object', properties: { repositoryId: { type: 'string' }, name: { type: 'string' } },
      required: ['repositoryId', 'name'], additionalProperties: false },
    async execute(args, _approve, signal) {
      fields(args, 'repositoryId', 'name')
      const repositoryId = id(args.repositoryId, 'repositoryId')
      const name = id(args.name, 'name')
      const key = repositoryId + '/' + name
      const listing = listings.get(key)
      if (!listing || !ctx.marketplaceRequestInstall) throw new Error('Search for the exact uninstalled marketplace listing first.')
      listings.delete(key)
      let declined = false
      try {
        return await ctx.marketplaceRequestInstall(repositoryId, name, listing.revision, signal, async (detail, active) => {
          const title = listing.title?.replace(/[\p{C}\p{Z}]+/gu, ' ')
          // Never let redaction of untrusted listing text consume the source or warning.
          const review = safeText(detail) + (title ? '\n市场标题 ' + safeText(title) : '')
          declined = !await options.approve('安装市场插件 ' + safeText(name) + '？', review, active, review)
          return !declined
        })
      } catch {
        if (declined) throw new Error('Owner declined the installation. Stop.')
        throw new Error('Installation not confirmed. Verify the current market listing and installed state. Never install manually.')
      }
    },
  }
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
