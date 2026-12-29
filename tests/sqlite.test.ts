import test from 'node:test'
import assert from 'node:assert/strict'
import {
  closeFlowxDatabase,
  openFlowxDatabase,
  withTransaction,
} from '../packages/sqlite/src/index.ts'
import { SqliteRunStore } from '../packages/run-store-sqlite/src/index.ts'
import { makeTempDir } from './helpers.ts'

test('sqlite shares a connection per data directory and preserves current data across restart', t => {
  const dir = makeTempDir('sqlite-restart-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  assert.equal(openFlowxDatabase(dir), db)
  db.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY)')
  db.exec('INSERT INTO sample VALUES (1)')
  closeFlowxDatabase(dir)
  const reopened = openFlowxDatabase(dir)
  assert.notEqual(reopened, db)
  assert.equal(reopened.prepare('SELECT id FROM sample').get()?.id, 1)
})

test('sqlite: withTransaction commits on success and rolls back on error', (t) => {
  const dir = makeTempDir('sqlite-txn-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  db.exec('CREATE TABLE t (value TEXT NOT NULL)')
  const insert = db.prepare('INSERT INTO t (value) VALUES (?)')
  insert.run('one')
  withTransaction(db, () => {
    insert.run('two')
    // Re-entrant withTransaction must join the open transaction.
    withTransaction(db, () => insert.run('three'))
  })
  assert.throws(
    () =>
      withTransaction(db, () => {
        insert.run('rolled-back')
        throw new Error('boom')
      }),
    /boom/,
  )
  const rows = db.prepare('SELECT value FROM t ORDER BY rowid').all() as Array<{ value: string }>
  assert.deepEqual(rows.map((row) => row.value), ['one', 'two', 'three'])
})

test('a failed journal batch leaves no partial run when its caller catches the error inside a transaction', t => {
  const dir = makeTempDir('sqlite-batch-')
  const db = openFlowxDatabase(dir)
  t.after(() => closeFlowxDatabase(dir))
  const store = new SqliteRunStore(db)
  const start = { type: 'run/created', data: {} }
  withTransaction(db, () => {
    store.append('other', [start])
    assert.throws(() => store.append('run', [start, { type: 'step/started', data: { input: 1n } }]), /BigInt/)
    assert.deepEqual(store.read('run'), [])
    store.append('run', [start, { type: 'run/completed', data: {} }])
  })
  assert.deepEqual(store.listRunIds(), ['other', 'run'])
  assert.deepEqual(store.read('run').map(event => event.seq), [1, 2])
})
