import { statusFromTail, triggerSummary } from '@flowx/runtime'
import type { Context } from '@flowx/kernel'
import type { JournalEvent, NewJournalEvent, RecentRun, RunStore, RunSummary } from '@flowx/runtime'
import {
  nowIso,
  openFlowxDatabase,
  withTransaction,
  type FlowxDatabase,
} from '@flowx/sqlite'

// Both projections seek the tail for status without decoding any step payloads.
function runWindow(definitionId?: string) {
  return `FROM run_events first JOIN run_events last ON last.run_id=first.run_id
    AND last.seq=(SELECT max(seq) FROM run_events WHERE run_id=first.run_id)
    WHERE first.type='run/created'
    ${definitionId === undefined ? '' : "AND json_extract(first.data,'$.definitionId')=?"}`
}

export class SqliteRunStore implements RunStore {
  private readonly db: FlowxDatabase
  private readonly insertNext: ReturnType<FlowxDatabase['prepare']>

  constructor(db: FlowxDatabase) {
    this.db = db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        ts TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      )
    `)
    this.db.exec('CREATE INDEX IF NOT EXISTS run_events_type ON run_events (run_id, type)')
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS run_starts_by_time ON run_events(ts) WHERE type='run/created';
      CREATE INDEX IF NOT EXISTS run_starts_by_workflow ON run_events(json_extract(data,'$.definitionId'),ts)
        WHERE type='run/created';
      CREATE INDEX IF NOT EXISTS run_wait_ids ON run_events(json_extract(data,'$.waitId'))
        WHERE type='step/waiting';
    `)
    this.insertNext = db.prepare(`
      INSERT INTO run_events (run_id, seq, ts, type, data)
      SELECT ?, ?, ?, ?, ?
      WHERE (SELECT COALESCE(MAX(seq), 0) FROM run_events WHERE run_id = ?) = ?
    `)
  }

  appendIfSeq(runId: string, expectedSeq: number, event: NewJournalEvent): JournalEvent | undefined {
    const seq = expectedSeq + 1
    const ts = nowIso()
    const result = this.insertNext.run(runId, seq, ts, event.type, JSON.stringify(event.data), runId, expectedSeq)
    if (!result.changes) return undefined
    return { runId, seq, ts, type: event.type, data: event.data }
  }

  append(runId: string, events: NewJournalEvent[]): JournalEvent[] {
    if (!events.length) return []
    return withTransaction(this.db, () => {
      const tail = this.db.prepare('SELECT MAX(seq) AS seq FROM run_events WHERE run_id=?').get(runId)
      let seq = Number(tail?.seq ?? 0)
      const insert = this.db.prepare('INSERT INTO run_events (run_id, seq, ts, type, data) VALUES (?, ?, ?, ?, ?)')
      return events.map(({ type, data }) => {
        const ts = nowIso()
        insert.run(runId, ++seq, ts, type, JSON.stringify(data))
        return { runId, seq, ts, type, data }
      })
    })
  }

  findWaitRun(waitId: string): string | undefined {
    const row = this.db.prepare(`SELECT run_id FROM run_events
      WHERE type='step/waiting' AND json_extract(data,'$.waitId')=? LIMIT 1`).get(waitId)
    if (row) return String(row.run_id)
  }

  listSummaries(definitionId?: string): RunSummary[] {
    // The single in-flight call advances callIndex without gaps. Seek the
    // last step instead of counting attempts or loading the full journal.
    const rows = this.db.prepare(`
      SELECT first.run_id, first.ts AS created, last.ts AS updated, last.type,
        json_extract(first.data, '$.definitionId') AS workflow,
        json_extract(first.data, '$.workflowInstanceId') AS instance,
        json_extract(first.data, '$.revision') AS revision,
        json_extract(first.data, '$.target') AS target,
        CASE WHEN json_type(first.data, '$.trigger') = 'object' THEN
          coalesce(json_extract(first.data, '$.triggerSummary'), json_extract(first.data, '$.trigger'))
        END AS source,
        (SELECT json_extract(step.data, '$.callIndex') FROM run_events step
          WHERE step.run_id=first.run_id AND step.type GLOB 'step/*'
          ORDER BY step.seq DESC LIMIT 1) AS calls
      ${runWindow(definitionId)}
    `).all(...(definitionId === undefined ? [] : [definitionId]))
    return rows.map(row => {
      const source = row.source && JSON.parse(String(row.source))
      return {
        runId: String(row.run_id), definitionId: String(row.workflow), revision: String(row.revision),
        workflowInstanceId: String(row.instance ?? ''),
        status: statusFromTail(String(row.type)), callCount: Number(row.calls ?? 0),
        createdAt: String(row.created), updatedAt: String(row.updated), trigger: triggerSummary(source),
        ...(row.target ? { target: JSON.parse(String(row.target)) } : {}),
      }
    })
  }

  recentRuns(limit: number, definitionId?: string): RecentRun[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Invalid run window')
    const rows = this.db.prepare(`
      SELECT first.run_id, first.ts AS created, last.ts AS updated, last.type,
        CASE WHEN json_type(first.data,'$.definitionId')='text'
          THEN substr(json_extract(first.data,'$.definitionId'),1,128) END AS workflow
      ${runWindow(definitionId)}
      ORDER BY first.ts DESC, first.rowid DESC LIMIT ?
    `).all(...(definitionId === undefined ? [limit] : [definitionId, limit]))
    return rows.map(row => ({
      runId: String(row.run_id),
      definitionId: row.workflow === null ? null : String(row.workflow),
      status: statusFromTail(String(row.type)),
      createdAt: String(row.created), updatedAt: String(row.updated),
    }))
  }

  read(runId: string): JournalEvent[] {
    const rows = this.db
      .prepare('SELECT seq, ts, type, data FROM run_events WHERE run_id = ? ORDER BY seq')
      .all(runId) as Array<{ seq: number; ts: string; type: string; data: string }>
    return rows.map((row) => ({
      runId,
      seq: Number(row.seq),
      ts: String(row.ts),
      type: String(row.type),
      data: JSON.parse(String(row.data)) as Record<string, unknown>,
    }))
  }

  listRunIds(): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT run_id FROM run_events ORDER BY run_id')
      .all() as Array<{ run_id: string }>
    return rows.map((row) => String(row.run_id))
  }
}

export interface RunStorePluginConfig {
  dataDir: string
}

export const inject: string[] = []

export function apply(ctx: Context, config: unknown): void {
  const dataDir = (config as Partial<RunStorePluginConfig> | undefined)?.dataDir
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new Error('flowx-run-store-sqlite requires config.dataDir')
  }
  const db = openFlowxDatabase(dataDir)
  ctx.provide('runStore', new SqliteRunStore(db))
}
