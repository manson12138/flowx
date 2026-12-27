import type { Context } from '@flowx/kernel'
import type { RecentRun } from '@flowx/runtime'
import { fields } from './helpers.ts'
import { readMetadata } from '../privacy.ts'
import type { Args } from '../types.ts'

function invalid(message: string): never { throw new Error(message) }

function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(`Expected an integer between ${min} and ${max}`)
  }
  return value
}

function term(value: unknown, max: number) {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid('Query empty or too long')
  return value.trim()
}

function summarize(rows: RecentRun[], limit: number, definitionId?: string) {
  const counts = { running: 0, waiting: 0, retry_wait: 0, completed: 0, failed: 0, cancelled: 0, interrupted: 0 }
  let completedMs = 0
  for (const row of rows) {
    counts[row.status]++
    if (row.status === 'completed') completedMs += Date.parse(row.updatedAt) - Date.parse(row.createdAt)
  }
  return {
    definitionId, latestBy: 'createdAt', limit, sampled: rows.length, counts,
    meanCompletedMs: counts.completed ? Math.round(completedMs / counts.completed) : null,
    oldestStart: rows.at(-1)?.createdAt, newestStart: rows[0]?.createdAt,
    recent: rows.slice(0, 3).map(row => ({
      definitionId: row.definitionId?.slice(0, 128), status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
    })),
  }
}

export function summaries(ctx: Context) {
  let remaining = 4, bytes = 8192
  return (key: string, args: Args) => {
    if (remaining-- <= 0 || bytes <= 0) invalid('Turn summary limit reached')
    const read = () => {
      if (key === 'workflows' && ctx.definitions?.catalog) {
        fields(args, 'limit', 'query')
        const query = term(args.query, 64) ?? ''
        const limit = integer(args.limit, query ? 5 : 0, 0, 5)
        const result = readMetadata(() => ctx.definitions.catalog!(query, limit))
        return { total: result.total, workflows: result.workflows.slice(0, limit).map(row => ({
          id: row.id.slice(0, 128), title: row.title?.slice(0, 64), triggersEnabled: row.triggersEnabled,
        })) }
      }
      if (key === 'runs' && ctx.runStore?.recentRuns) {
        fields(args, 'limit', 'definitionId')
        const id = term(args.definitionId, 128)
        const limit = integer(args.limit, 20, 1, 50)
        return summarize(readMetadata(() => ctx.runStore.recentRuns!(limit, id)).slice(0, limit), limit, id)
      }
      invalid('Summary unavailable')
    }
    const result = read()
    const size = Buffer.byteLength(JSON.stringify(result))
    if (size > Math.min(bytes, 4096)) invalid('Summary too large. Narrow the query.')
    bytes -= size
    return result
  }
}
