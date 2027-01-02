/**
 * Row-write integration tests against the provisioned, disposable TEST_DATABASE_URL database (the
 * integration setup points DATABASE_URL at it too). The unique-value locks run for real
 * everywhere; the `rows_version` cases also need the deferred trigger and skip without it.
 */
import { db } from '@sim/db'
import { userTableDefinitions, userTableRows, userTableRowSecretProvenance } from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { tableBillingMock, tableBillingMockFns } from '@sim/testing/mocks/table-billing.mock'
import { tableTriggerMock, tableTriggerMockFns } from '@sim/testing/mocks/table-trigger.mock'
import { tableWorkflowColumnsMock } from '@sim/testing/mocks/table-workflow-columns.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/table/billing', () => tableBillingMock)
vi.mock('@/lib/table/trigger', () => tableTriggerMock)
vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)
vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

import { encryptSecret } from '@/lib/core/security/encryption'
import { addTableColumn, deleteColumn, updateColumnConstraints } from '@/lib/table/columns/service'
import { getMaxRowSizeBytes } from '@/lib/table/constants'
import { TableQueryValidationError } from '@/lib/table/errors'
import { bulkInsertImportBatch, importAppendRows, importReplaceRows } from '@/lib/table/import-data'
import { selectExportRowPage } from '@/lib/table/jobs/service'
import type { DbTransaction } from '@/lib/table/planner'
import { readCurrentRowsVersion } from '@/lib/table/row-changes'
import { decodeCursor } from '@/lib/table/rows/cursor'
import { writeExecutionsPatches } from '@/lib/table/rows/executions'
import { writeKeyedRowsWithTx } from '@/lib/table/rows/keyed-write'
import { lockLiveTableSchema } from '@/lib/table/rows/live-schema'
import { loadTableRowSecretProvenance } from '@/lib/table/rows/secret-provenance'
import {
  batchInsertRows,
  batchUpdateRows,
  deleteRowsByFilter,
  insertRow,
  queryRows,
  replaceTableRows,
  updateRow,
  updateRowsByFilter,
  upsertRow,
} from '@/lib/table/rows/service'
import { lockUniqueColumns, lockUniqueValues } from '@/lib/table/rows/unique-locks'
import { getTableById, withTableWriteTx } from '@/lib/table/service'
import { getOrCreateTableSnapshot } from '@/lib/table/snapshot-cache'
import { buildFilterClause, buildPredicateClause } from '@/lib/table/sql'
import { setTableTxTimeouts } from '@/lib/table/tx'
import type {
  ColumnDefinition,
  JsonValue,
  RowData,
  TableDefinition,
  TablePredicate,
} from '@/lib/table/types'
import { checkBatchUniqueConstraintsDb } from '@/lib/table/validation'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const url = readTestDatabaseUrl()
if (process.env.DATABASE_URL !== url) {
  throw new Error('This suite requires only the disposable local test database')
}
const control = postgres(url, { max: 4, onnotice: () => {} })
const workspaceId = generateId()
const userId = generateId()

/**
 * Whether `rows_version` advances at commit (0390; `db:push` installs it too). A database migrated
 * only through 0240 has a statement-level UPDATE trigger under the same name, so only the deferred
 * constraint trigger enables the `rows_version` cases.
 */
const [{ bumpsAtCommit }] = await control<{ bumpsAtCommit: boolean }[]>`SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE t.tgrelid = 'user_table_rows'::regclass
    AND t.tgname = 'user_table_rows_version_update_trigger'
    AND t.tgconstraint <> 0
    AND t.tgdeferrable
    AND t.tginitdeferred
    AND p.proname = 'bump_user_table_rows_version_at_commit'
) AS "bumpsAtCommit"`

/** Whether a cell write demotes the row's secret provenance (0283's migration-only trigger). */
const [{ demotesProvenance }] = await control<{ demotesProvenance: boolean }[]>`SELECT EXISTS (
  SELECT 1 FROM pg_trigger
  WHERE tgrelid = 'user_table_rows'::regclass AND tgname = 'user_table_rows_secret_provenance_demote'
) AS "demotesProvenance"`

/** Whether the row triggers log to `user_table_row_changes` (0402) rather than lock the definition. */
const [{ logsRowChanges }] = await control<{ logsRowChanges: boolean }[]>`SELECT EXISTS (
  SELECT 1 FROM pg_proc
  WHERE proname = 'increment_user_table_row_count_stmt' AND prosrc LIKE '%user_table_row_changes%'
) AS "logsRowChanges"`

async function createTable(columns: ColumnDefinition[]): Promise<TableDefinition> {
  const id = generateId()
  await db
    .insert(userTableDefinitions)
    .values({ id, workspaceId, name: id, schema: { columns }, createdBy: userId })
  const table = await getTableById(id)
  if (!table) throw new Error('Fixture table was not created')
  return table
}

async function seedRows(
  tableId: string,
  rows: Array<{ id: string; data: RowData; orderKey: string | null; position?: number }>
) {
  await db
    .insert(userTableRows)
    .values(rows.map((row) => ({ ...row, tableId, workspaceId, createdAt: new Date(0) })))
}

async function rowsVersion(tableId: string): Promise<number> {
  const version = await readCurrentRowsVersion(tableId)
  if (version === null) throw new Error('Fixture table missing')
  return version
}

const textColumns = (...ids: string[]): ColumnDefinition[] =>
  ids.map((id) => ({ id, name: id, type: 'string' }))

/** Sessions waiting on the table's schema lock, matched by the key's hash as `pg_locks` shows it. */
async function schemaLockWaiters(tableId: string): Promise<number> {
  const [{ waiting }] = await control<{ waiting: number }[]>`
    WITH lock AS (SELECT hashtextextended(${`user_table_schema:${tableId}`}, 0) AS key)
    SELECT count(*)::int AS waiting FROM pg_locks l CROSS JOIN lock
    WHERE l.locktype = 'advisory' AND NOT l.granted
      AND l.classid = ((lock.key >> 32) & 4294967295)::oid
      AND l.objid = (lock.key & 4294967295)::oid`
  return waiting
}

/** Polls until exactly `expected` sessions wait on the table's schema lock, and asserts it. */
async function untilSchemaLockWaiters(tableId: string, expected: number) {
  let waiting = 0
  for (let attempt = 0; attempt < 400 && waiting !== expected; attempt++) {
    await sleep(5)
    waiting = await schemaLockWaiters(tableId)
  }
  expect(waiting).toBe(expected)
}

type LockWaiters = { onDefinitionRow: number; onValueLock: number }

/** The session {@link raceUnderHeldDefinitionRow} holds the definition row in, while it does. */
let definitionRowHolder: number | null = null

/**
 * Polls until exactly `expected.onDefinitionRow` sessions wait on the held definition row (directly,
 * or queued behind an earlier waiter for it) and `expected.onValueLock` wait on one of the table's
 * unique locks, and returns the last count seen. Both counts are scoped to the table, so concurrent
 * suites cannot skew them: a unique-lock waiter waits on the table's unique lock itself, or on a
 * value lock while holding the table's unique lock shared.
 */
async function waitForLockWaiters(tableId: string, expected: LockWaiters) {
  const uniqueLockKey = `user_table_unique:${tableId}`
  let waiting: LockWaiters = { onDefinitionRow: 0, onValueLock: 0 }
  for (let attempt = 0; attempt < 400; attempt++) {
    await sleep(5)
    ;[waiting] = await control<LockWaiters[]>`
      WITH RECURSIVE behind_holder(pid) AS (
        SELECT pid FROM pg_stat_activity
        WHERE ${definitionRowHolder ?? 0}::int = ANY (pg_blocking_pids(pid))
        UNION
        SELECT a.pid FROM pg_stat_activity a
        JOIN behind_holder b ON b.pid = ANY (pg_blocking_pids(a.pid))
      ), lock AS (
        SELECT hashtextextended(${uniqueLockKey}, 0) AS unique_key
      ), advisory AS (
        SELECT l.pid, l.granted,
          l.classid = ((lock.unique_key >> 32) & 4294967295)::oid
            AND l.objid = (lock.unique_key & 4294967295)::oid AS is_unique
        FROM pg_locks l CROSS JOIN lock
        WHERE l.locktype = 'advisory'
          AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
      )
      SELECT
        (SELECT count(*) FROM pg_stat_activity a JOIN behind_holder USING (pid)
          WHERE a.wait_event IN ('tuple', 'transactionid'))::int AS "onDefinitionRow",
        count(*) FILTER (
          WHERE NOT granted AND (
            is_unique OR pid IN (SELECT pid FROM advisory WHERE granted AND is_unique)
          )
        )::int AS "onValueLock"
      FROM advisory`
    if (
      waiting.onDefinitionRow === expected.onDefinitionRow &&
      waiting.onValueLock === expected.onValueLock
    ) {
      break
    }
  }
  return waiting
}

/**
 * Holds the table's definition row `FOR UPDATE` while `writes` start, and releases it only once
 * exactly `onDefinitionRow` of them wait on it and `onValueLock` wait on a unique-value lock. An
 * insert's row write checks the row's foreign key to the definition, after its value locks and
 * unique check, so this pins every write mid-flight; releasing any earlier could let them run
 * one after another and prove nothing about the race.
 */
async function raceUnderHeldDefinitionRow(
  tableId: string,
  writes: Array<() => Promise<unknown>>,
  expected: LockWaiters
): Promise<PromiseSettledResult<unknown>[]> {
  const holder = await control.reserve()
  try {
    await holder`BEGIN`
    const [{ pid }] = await holder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    definitionRowHolder = pid
    await holder`SELECT 1 FROM user_table_definitions WHERE id = ${tableId} FOR UPDATE`
    const racers = Promise.allSettled(writes.map((write) => write()))
    expect(await waitForLockWaiters(tableId, expected)).toEqual(expected)
    await holder`COMMIT`
    return await racers
  } finally {
    definitionRowHolder = null
    await holder`ROLLBACK`.catch(() => {})
    holder.release()
  }
}

describe('table row writes against real PostgreSQL', () => {
  beforeAll(async () => {
    await control`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
      VALUES (${userId}, 'Row write fixture', ${`${userId}@example.test`}, true, now(), now())`
    await control.begin(async (tx) => {
      await tx`INSERT INTO project (id, name, owner_id) VALUES (${workspaceId}, 'Fixture project', ${userId})`
      await tx`INSERT INTO workspace (id, project_id, name, owner_id, billed_account_user_id)
        VALUES (${workspaceId}, ${workspaceId}, 'Row write fixtures', ${userId}, ${userId})`
    })
  })

  beforeEach(() => {
    tableBillingMockFns.mockAssertRowCapacity.mockResolvedValue(10_000)
  })

  afterAll(async () => {
    await control.begin(async (tx) => {
      await tx`DELETE FROM workspace WHERE id = ${workspaceId}`
      await tx`DELETE FROM project WHERE id = ${workspaceId}`
    })
    await control`DELETE FROM "user" WHERE id = ${userId}`
    await control.end()
  })

  it.each(['upsert', 'single', 'filter', 'batch'] as const)(
    'preserves the content binding of an identical %s write without healing existing faults',
    async (kind) => {
      const secret = 'fixture-no-op-content-secret'
      const encryptedValue = (await encryptSecret(secret)).encrypted
      for (const state of ['exact', 'unknown', 'stale'] as const) {
        const table = await createTable([
          { id: 'key', name: 'key', type: 'string', unique: true },
          ...textColumns('note'),
        ])
        const rowId = generateId()
        const data = { key: 'stable', note: secret }
        const revision = new Date('2026-10-01T00:00:00.000Z')
        await db.insert(userTableRows).values({
          id: rowId,
          tableId: table.id,
          workspaceId,
          data,
          orderKey: 'a0',
          createdAt: revision,
          updatedAt: revision,
          secretProvenanceVersion: 1,
        })
        await db.insert(userTableRowSecretProvenance).values({
          rowId,
          contentUpdatedAt: state === 'stale' ? new Date(0) : revision,
          status: state === 'unknown' ? 'unknown' : 'exact',
          entries:
            state === 'unknown'
              ? []
              : [
                  {
                    columnId: 'note',
                    encryptedValue,
                    name: 'ROW_TOKEN',
                    sourceUserId: userId,
                    sourceWorkspaceId: workspaceId,
                  },
                ],
        })
        const base = {
          tableId: table.id,
          workspaceId,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          secretProvenance: undefined,
        }
        const write = async (note: string) => {
          if (kind === 'upsert')
            await upsertRow(
              { ...base, data: { ...data, note }, conflictTarget: 'key' },
              table,
              'noop-provenance'
            )
          else if (kind === 'single')
            await updateRow({ ...base, rowId, data: { note } }, table, 'noop-provenance')
          else if (kind === 'filter') {
            const result = await updateRowsByFilter(
              table,
              {
                filter: { key: 'stable' },
                data: { note },
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              'noop-provenance'
            )
            expect(result.affectedRowIds).toEqual([rowId])
          } else
            await batchUpdateRows(
              { ...base, updates: [{ rowId, data: { note } }] },
              table,
              'noop-provenance'
            )
        }
        await write(secret)
        const [stored] = await db.select().from(userTableRows).where(eq(userTableRows.id, rowId))
        expect(stored.updatedAt).toEqual(revision)
        const scope = { userId, workspaceId }
        const evidence = await loadTableRowSecretProvenance([stored], scope)
        expect(evidence.complete).toBe(state === 'exact')
        if (state === 'exact') {
          const registry = new ResolvedSecretTraceRegistry([], scope)
          expect(
            await registry.importProvenance(evidence, { trusted: true, origin: 'no-op-read' })
          ).toBe(true)
          const shown = projectResolvedSecretModelContent(stored.data, registry)
          expect(shown).toMatchObject({ safe: true, value: { note: '{{ROW_TOKEN}}' } })
        }
        if (demotesProvenance) {
          await write('changed content')
          const [changed] = await db.select().from(userTableRows).where(eq(userTableRows.id, rowId))
          expect(changed.data).toEqual({ key: 'stable', note: 'changed content' })
          expect(changed.updatedAt.getTime()).toBeGreaterThan(revision.getTime())
          expect(changed.secretProvenanceVersion).toBeNull()
        }
      }
    }
  )

  it('gives a keyed write that only patches and deletes the bulk statement timeout', async () => {
    const table = await createTable([
      { id: 'key', name: 'key', type: 'string', unique: true },
      ...textColumns('note'),
    ])
    await seedRows(table.id, [
      { id: generateId(), data: { key: 'kept', note: 'old' }, orderKey: 'a0' },
      { id: generateId(), data: { key: 'gone', note: 'old' }, orderKey: 'a1' },
    ])

    const timeout = await withTableWriteTx(table.id, async (locked, tx) => {
      const written = await writeKeyedRowsWithTx(
        tx.trx,
        locked,
        {
          keyColumnId: 'key',
          columnIds: ['key', 'note'],
          rows: [{ key: 'kept', note: 'new' }],
          allowDelete: true,
        },
        { userId, capabilityGovernedUserId: null, capabilityGovernedHoldsGrants: false },
        'keyed-timeout'
      )
      expect(written).toMatchObject({ inserted: 0, updated: 1, deleted: 1 })
      const [setting] = await tx.trx.execute<{ timeout: string }>(
        sql`SELECT current_setting('statement_timeout') AS timeout`
      )
      return setting?.timeout
    })

    // The reshape's own transaction opens at the 10s default; the row API's bulk writes run at 60s.
    expect(timeout).toBe('1min')
  })

  it('keeps the timeouts of the transaction a column write joins', async () => {
    const table = await createTable([{ id: 'key', name: 'key', type: 'string' }])

    const timeouts = await withTableWriteTx(table.id, async (locked, tx) => {
      await setTableTxTimeouts(tx.trx, { statementMs: 120_000, idleMs: 120_000 })
      await addTableColumn(locked.id, { name: 'note', type: 'string' }, 'joined-timeouts', { tx })
      const [setting] = await tx.trx.execute<{ statement: string; idle: string }>(
        sql`SELECT current_setting('statement_timeout') AS statement,
          current_setting('idle_in_transaction_session_timeout') AS idle`
      )
      return setting
    })

    expect(timeouts).toEqual({ statement: '2min', idle: '2min' })
  })

  describe('unique columns under concurrent writes', () => {
    const uniqueColumns: ColumnDefinition[] = [
      { id: 'email', name: 'email', type: 'string', unique: true },
      { id: 'score', name: 'score', type: 'number', unique: true },
    ]

    const insertEmail = (table: TableDefinition, email: string) =>
      insertRow(
        {
          tableId: table.id,
          workspaceId,
          data: { email },
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        table,
        'unique-race'
      )

    async function storedCount(tableId: string, match: Record<string, JsonValue>) {
      const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
        FROM user_table_rows WHERE table_id = ${tableId} AND data @> ${control.json(match)}`
      return count
    }

    const fulfilled = (results: PromiseSettledResult<unknown>[]) =>
      results.filter((result) => result.status === 'fulfilled').length

    it('rejects the second of two concurrent single-row inserts of the same value', async () => {
      const table = await createTable(uniqueColumns)

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          () => insertEmail(table, 'dup@example.test'),
          () => insertEmail(table, 'dup@example.test'),
        ],
        { onDefinitionRow: 1, onValueLock: 1 }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(1)
    })

    it('treats values the unique check equates as the same value', async () => {
      const table = await createTable(uniqueColumns)
      const insertScore = (score: string | number) => () =>
        insertRow(
          {
            tableId: table.id,
            workspaceId,
            data: { score },
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'unique-race'
        )

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [insertScore('8'), insertScore(8)],
        {
          onDefinitionRow: 1,
          onValueLock: 1,
        }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { score: 8 })).toBe(1)
    })

    it('lets concurrent inserts of different values proceed together', async () => {
      const table = await createTable(uniqueColumns)

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [() => insertEmail(table, 'a@example.test'), () => insertEmail(table, 'b@example.test')],
        { onDefinitionRow: 2, onValueLock: 0 }
      )

      expect(fulfilled(results)).toBe(2)
    })

    it('rejects a single insert racing a batch insert that holds the same value', async () => {
      const table = await createTable(uniqueColumns)

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          () =>
            batchInsertRows(
              {
                tableId: table.id,
                workspaceId,
                rows: [{ email: 'x@example.test' }, { email: 'dup@example.test' }],
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'unique-race'
            ),
          () => insertEmail(table, 'dup@example.test'),
        ],
        { onDefinitionRow: 1, onValueLock: 1 }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(1)
    })

    it('rejects an edit to a value a concurrent insert is writing', async () => {
      const table = await createTable(uniqueColumns)
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { email: 'a@example.test' }, orderKey: 'a0' },
      ])

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          () => insertEmail(table, 'dup@example.test'),
          async () => {
            // Start the edit only once the insert has passed its check and holds its locks.
            expect(
              await waitForLockWaiters(table.id, { onDefinitionRow: 1, onValueLock: 0 })
            ).toEqual({
              onDefinitionRow: 1,
              onValueLock: 0,
            })
            return updateRow(
              {
                tableId: table.id,
                rowId: `${table.id}-a`,
                workspaceId,
                data: { email: 'dup@example.test' },
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'unique-race'
            )
          },
        ],
        { onDefinitionRow: 1, onValueLock: 1 }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(1)
    })

    it('lets a replace that adds the first unique column wait out a writer on an older schema', async () => {
      const table = await createTable([{ id: 'name', name: 'name', type: 'string' }])
      // The writer resolved the table while it still had a unique column, so it holds the unique
      // lock shared and will write its row next.
      const stale: TableDefinition = {
        ...table,
        schema: { columns: [...table.schema.columns, ...uniqueColumns] },
      }
      let holdsUniqueLock!: () => void
      const holding = new Promise<void>((resolve) => {
        holdsUniqueLock = resolve
      })
      let release!: () => void
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      const writer = db.transaction(async (trx) => {
        await lockUniqueValues(trx, stale, [{ email: 'stale@example.test' }])
        holdsUniqueLock()
        await released
        await trx.insert(userTableRows).values({
          id: `${table.id}-stale`,
          tableId: table.id,
          workspaceId,
          data: { email: 'stale@example.test' },
          orderKey: 'a0',
        })
      })
      await holding

      let replace: Promise<unknown> | undefined
      try {
        replace = importReplaceRows(
          table,
          [{ id: 'code', name: 'code', type: 'string', unique: true }],
          { rows: [{ name: 'fresh', code: 'c-1' }], workspaceId },
          'unique-race'
        )
        expect(await waitForLockWaiters(table.id, { onDefinitionRow: 0, onValueLock: 1 })).toEqual({
          onDefinitionRow: 0,
          onValueLock: 1,
        })
      } finally {
        release()
      }

      const results = await Promise.allSettled([writer, replace])
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
    })

    it('holds a bounded number of locks however many unique columns a table has', async () => {
      const wide: ColumnDefinition[] = Array.from({ length: 100 }, (_, i) => ({
        id: `code_${i}`,
        name: `code_${i}`,
        type: 'string',
        unique: true,
      }))
      const table = await createTable(wide)
      const row = Object.fromEntries(wide.map((_, i) => [`code_${i}`, `value-${i}`]))
      const advisoryLocksHeld = async (lock: (trx: DbTransaction) => Promise<void>) =>
        db.transaction(async (trx) => {
          await lock(trx)
          const [{ held }] = await trx.execute<{ held: number }>(sql`SELECT count(*)::int AS held
            FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`)
          return held
        })

      expect(await advisoryLocksHeld((trx) => lockUniqueValues(trx, table, [row]))).toBe(1)
      expect(await advisoryLocksHeld((trx) => lockUniqueColumns(trx, table))).toBe(1)
      const narrow = { code_0: 'value-0', code_1: 'value-1' }
      expect(await advisoryLocksHeld((trx) => lockUniqueValues(trx, table, [narrow]))).toBe(3)
    })

    it('serializes a batch over the value-lock cap against a single insert of the same value', async () => {
      const table = await createTable(uniqueColumns)
      // More values than the per-transaction value-lock cap, so the batch locks the column instead.
      const rows = Array.from({ length: 80 }, (_, i) => ({ email: `bulk-${i}@example.test` }))
      rows.push({ email: 'dup@example.test' })

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          () =>
            batchInsertRows(
              {
                tableId: table.id,
                workspaceId,
                rows,
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'unique-race'
            ),
          () => insertEmail(table, 'dup@example.test'),
        ],
        { onDefinitionRow: 1, onValueLock: 1 }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(1)
    })

    it('rejects the second of two concurrent batches over the value-lock cap that share a value', async () => {
      const table = await createTable(uniqueColumns)
      const batch = (prefix: string) => () =>
        batchInsertRows(
          {
            tableId: table.id,
            workspaceId,
            rows: [
              ...Array.from({ length: 100 }, (_, i) => ({ email: `${prefix}-${i}@example.test` })),
              { email: 'shared@example.test' },
            ],
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'unique-race'
        )

      const results = await raceUnderHeldDefinitionRow(table.id, [batch('left'), batch('right')], {
        onDefinitionRow: 1,
        onValueLock: 1,
      })

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'shared@example.test' })).toBe(1)
    })

    it('rejects an import batch racing a single insert of the same value', async () => {
      const table = await createTable(uniqueColumns)

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          () => insertEmail(table, 'dup@example.test'),
          async () => {
            // Start the import only once the insert has passed its check and holds its locks.
            expect(
              await waitForLockWaiters(table.id, { onDefinitionRow: 1, onValueLock: 0 })
            ).toEqual({
              onDefinitionRow: 1,
              onValueLock: 0,
            })
            return bulkInsertImportBatch(
              {
                tableId: table.id,
                workspaceId,
                rows: [{ email: 'x@example.test' }, { email: 'dup@example.test' }],
                startPosition: 0,
              },
              table,
              'unique-race'
            )
          },
        ],
        { onDefinitionRow: 1, onValueLock: 1 }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(1)
    })

    it('rejects a batch update that writes one value to two rows', async () => {
      const table = await createTable(uniqueColumns)
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { email: 'a@example.test' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { email: 'b@example.test' }, orderKey: 'a1' },
      ])

      await expect(
        batchUpdateRows(
          {
            tableId: table.id,
            workspaceId,
            updates: [
              { rowId: `${table.id}-a`, data: { email: 'dup@example.test' } },
              { rowId: `${table.id}-b`, data: { email: 'dup@example.test' } },
            ],
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'unique-batch-update'
        )
      ).rejects.toThrow(/must be unique/)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(0)
    })

    it('updates 20 rows with the same statements as 2, writing and clearing their run state', async () => {
      const completed = {
        status: 'completed' as const,
        executionId: null,
        jobId: null,
        workflowId: 'workflow-1',
        error: null,
      }
      async function updateStatementCount(count: number) {
        const table = await createTable(uniqueColumns)
        const ids = Array.from({ length: count }, (_, index) => `${table.id}-${index}`)
        await seedRows(
          table.id,
          ids.map((id, index) => ({
            id,
            data: { email: `${index}@before.test`, score: index },
            orderKey: `a${index}`,
          }))
        )
        await control`INSERT INTO table_row_executions (table_id, row_id, group_id, status, workflow_id)
          SELECT ${table.id}, id, 'cleared', 'completed', 'workflow-1' FROM unnest(${ids}::text[]) AS id`

        const statements = await captureStatements(db, () =>
          batchUpdateRows(
            {
              tableId: table.id,
              workspaceId,
              updates: ids.map((rowId, index) => ({
                rowId,
                data: { email: `${index}@after.test` },
                executionsPatch: { written: completed, cleared: null },
              })),
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'batch-update-statements'
          )
        )

        const rows = await control<{ email: string; score: number }[]>`
          SELECT data->>'email' AS email, (data->>'score')::int AS score FROM user_table_rows
          WHERE table_id = ${table.id} ORDER BY (data->>'score')::int`
        expect(rows).toEqual(
          ids.map((_, index) => ({ email: `${index}@after.test`, score: index }))
        )
        const runState = await control<{ group_id: string; count: number }[]>`
          SELECT group_id, count(*)::int AS count FROM table_row_executions
          WHERE table_id = ${table.id} GROUP BY group_id`
        expect(runState).toEqual([{ group_id: 'written', count }])
        return statements.length
      }

      expect(await updateStatementCount(20)).toBe(await updateStatementCount(2))
    })

    it('folds repeated run-state writes to one cell as consecutive writes leave it', async () => {
      const table = await createTable(uniqueColumns)
      const [clearedRow, stickyRow] = [`${table.id}-cleared`, `${table.id}-sticky`]
      await seedRows(table.id, [
        { id: clearedRow, data: {}, orderKey: 'a0' },
        { id: stickyRow, data: {}, orderKey: 'a1' },
      ])
      const details = (matchedProvider: string) => ({
        startedAt: '2026-12-01T00:00:00.000Z',
        completedAt: '2026-12-01T00:00:01.000Z',
        durationMs: 1000,
        totalCost: 0,
        matchedProvider,
        aborted: false,
        providers: [],
      })
      await control`INSERT INTO table_row_executions
        (table_id, row_id, group_id, status, workflow_id, enrichment_details)
        VALUES (${table.id}, ${clearedRow}, 'group', 'completed', 'workflow-1',
          ${control.json(details('stored'))})`
      const run = {
        status: 'completed' as const,
        executionId: null,
        jobId: null,
        workflowId: 'workflow-1',
        error: null,
      }

      // Batch updates refuse a repeated row, so this drives the writer directly, as a future
      // caller with repeated cells would.
      await db.transaction((trx) =>
        writeExecutionsPatches(trx, table.id, [
          // Cleared, then rewritten without details: the stored details must not survive.
          { rowId: clearedRow, patch: { group: null } },
          { rowId: clearedRow, patch: { group: run } },
          // Written with details, then without: the earlier details stick.
          { rowId: stickyRow, patch: { group: { ...run, enrichmentDetails: details('first') } } },
          { rowId: stickyRow, patch: { group: run } },
        ])
      )

      const stored = await control<{ row_id: string; provider: string | null }[]>`
        SELECT row_id, enrichment_details->>'matchedProvider' AS provider
        FROM table_row_executions WHERE table_id = ${table.id} ORDER BY row_id`
      expect(stored).toEqual([
        { row_id: clearedRow, provider: null },
        { row_id: stickyRow, provider: 'first' },
      ])
    })

    it("swaps two rows' values in one batch update", async () => {
      const table = await createTable(uniqueColumns)
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { email: 'a@example.test' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { email: 'b@example.test' }, orderKey: 'a1' },
      ])

      await batchUpdateRows(
        {
          tableId: table.id,
          workspaceId,
          updates: [
            { rowId: `${table.id}-a`, data: { email: 'b@example.test' } },
            { rowId: `${table.id}-b`, data: { email: 'a@example.test' } },
          ],
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        table,
        'unique-batch-swap'
      )

      const rows = await control<{ id: string; email: string }[]>`
        SELECT id, data->>'email' AS email FROM user_table_rows WHERE table_id = ${table.id}
        ORDER BY id`
      expect(rows).toEqual([
        { id: `${table.id}-a`, email: 'b@example.test' },
        { id: `${table.id}-b`, email: 'a@example.test' },
      ])
    })

    it('refuses a batch update writing a value a row outside the batch holds', async () => {
      const table = await createTable(uniqueColumns)
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { email: 'a@example.test' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { email: 'b@example.test' }, orderKey: 'a1' },
        { id: `${table.id}-c`, data: { email: 'c@example.test' }, orderKey: 'a2' },
      ])

      await expect(
        batchUpdateRows(
          {
            tableId: table.id,
            workspaceId,
            updates: [
              { rowId: `${table.id}-a`, data: { email: 'b@example.test' } },
              { rowId: `${table.id}-b`, data: { email: 'c@example.test' } },
            ],
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'unique-batch-outside'
        )
      ).rejects.toThrow(/must be unique/)
      expect(await storedCount(table.id, { email: 'c@example.test' })).toBe(1)
    })

    it('refuses a batch update writing the value of a batch row that keeps it', async () => {
      const table = await createTable(uniqueColumns)
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { email: 'a@example.test' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { email: 'b@example.test', score: 1 }, orderKey: 'a1' },
      ])

      await expect(
        batchUpdateRows(
          {
            tableId: table.id,
            workspaceId,
            updates: [
              { rowId: `${table.id}-a`, data: { email: 'b@example.test' } },
              { rowId: `${table.id}-b`, data: { score: 2 } },
            ],
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'unique-batch-kept'
        )
      ).rejects.toThrow(/must be unique/)
      expect(await storedCount(table.id, { email: 'b@example.test' })).toBe(1)
    })

    it('refuses a batch update writing a value a concurrent edit gives a batch row that keeps it', async () => {
      const table = await createTable(uniqueColumns)
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { email: 'a@example.test' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { email: 'b@example.test' }, orderKey: 'a1' },
      ])

      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          () =>
            updateRow(
              {
                tableId: table.id,
                rowId: `${table.id}-a`,
                workspaceId,
                data: { email: 'dup@example.test' },
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'unique-race'
            ),
          async () => {
            // Read row a before the edit commits, so the batch holds its old email.
            expect(
              await waitForLockWaiters(table.id, { onDefinitionRow: 1, onValueLock: 0 })
            ).toEqual({ onDefinitionRow: 1, onValueLock: 0 })
            return batchUpdateRows(
              {
                tableId: table.id,
                workspaceId,
                updates: [
                  { rowId: `${table.id}-a`, data: { score: 5 } },
                  { rowId: `${table.id}-b`, data: { email: 'dup@example.test' } },
                ],
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'unique-race'
            )
          },
        ],
        { onDefinitionRow: 1, onValueLock: 1 }
      )

      expect(fulfilled(results)).toBe(1)
      expect(await storedCount(table.id, { email: 'dup@example.test' })).toBe(1)
    })

    it('rejects a batch update that writes one JSON value to two rows in different key orders', async () => {
      const table = await createTable([{ id: 'meta', name: 'meta', type: 'json', unique: true }])
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { meta: { n: 1 } }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { meta: { n: 2 } }, orderKey: 'a1' },
      ])

      await expect(
        batchUpdateRows(
          {
            tableId: table.id,
            workspaceId,
            updates: [
              { rowId: `${table.id}-a`, data: { meta: { x: 1, y: 2 } } },
              { rowId: `${table.id}-b`, data: { meta: { y: 2, x: 1 } } },
            ],
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'unique-batch-update'
        )
      ).rejects.toThrow(/must be unique/)
      expect(await storedCount(table.id, { meta: { x: 1, y: 2 } })).toBe(0)
    })

    describe('json columns compare whole values', () => {
      const jsonColumns: ColumnDefinition[] = [
        { id: 'meta', name: 'meta', type: 'json', unique: true },
      ]

      const insertMeta = (table: TableDefinition, meta: JsonValue) =>
        insertRow(
          {
            tableId: table.id,
            workspaceId,
            data: { meta },
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'json-unique'
        )

      async function metaValues(tableId: string): Promise<JsonValue[]> {
        const rows = await control<{ meta: JsonValue }[]>`SELECT data->'meta' AS meta
          FROM user_table_rows WHERE table_id = ${tableId} ORDER BY created_at, id`
        return rows.map((row) => row.meta)
      }

      it('accepts an object or array that a stored value merely contains', async () => {
        const table = await createTable(jsonColumns)
        await seedRows(table.id, [
          { id: `${table.id}-a`, data: { meta: { a: 1, b: 2 } }, orderKey: 'a0' },
          { id: `${table.id}-b`, data: { meta: [1, 2, 3] }, orderKey: 'a1' },
        ])

        await expect(insertMeta(table, { a: 1 })).resolves.toBeDefined()
        await expect(insertMeta(table, [1])).resolves.toBeDefined()
        expect(await storedCount(table.id, { meta: { a: 1 } })).toBe(2)
      })

      it('rejects the same object in a different key order', async () => {
        const table = await createTable(jsonColumns)
        await seedRows(table.id, [
          { id: `${table.id}-a`, data: { meta: { a: 1, b: 2 } }, orderKey: 'a0' },
        ])
        const batch = (rows: RowData[]) => ({
          tableId: table.id,
          workspaceId,
          rows,
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        })

        await expect(insertMeta(table, { b: 2, a: 1 })).rejects.toThrow(/must be unique/)
        await expect(
          batchInsertRows(batch([{ meta: { b: 2, a: 1 } }]), table, 'json-unique')
        ).rejects.toThrow(/must be unique/)
        await expect(
          replaceTableRows(
            batch([{ meta: { b: 2, a: 1 } }, { meta: { a: 1, b: 2 } }]),
            table,
            'json-unique'
          )
        ).rejects.toThrow(/must be unique/)
        expect(await metaValues(table.id)).toEqual([{ a: 1, b: 2 }])
      })

      it('upserts on a JSON conflict target without overwriting a row that contains it', async () => {
        const table = await createTable(jsonColumns)
        await seedRows(table.id, [
          { id: `${table.id}-a`, data: { meta: { a: 1, b: 2 } }, orderKey: 'a0' },
        ])

        const result = await upsertRow(
          {
            tableId: table.id,
            workspaceId,
            data: { meta: { a: 1 } },
            conflictTarget: 'meta',
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'json-unique'
        )

        expect(result.operation).toBe('insert')
        expect(await metaValues(table.id)).toEqual([{ a: 1, b: 2 }, { a: 1 }])
      })

      it('accepts a batch update of values contained in other rows', async () => {
        const table = await createTable(jsonColumns)
        await seedRows(table.id, [
          { id: `${table.id}-a`, data: { meta: { n: 1 } }, orderKey: 'a0' },
          { id: `${table.id}-b`, data: { meta: { n: 2 } }, orderKey: 'a1' },
          { id: `${table.id}-c`, data: { meta: { a: 1, b: 2, c: 3 } }, orderKey: 'a2' },
        ])

        await batchUpdateRows(
          {
            tableId: table.id,
            workspaceId,
            updates: [
              { rowId: `${table.id}-a`, data: { meta: { a: 1 } } },
              { rowId: `${table.id}-b`, data: { meta: { a: 1, b: 2 } } },
            ],
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'json-unique'
        )

        expect(await metaValues(table.id)).toEqual([{ a: 1 }, { a: 1, b: 2 }, { a: 1, b: 2, c: 3 }])
      })

      it('locks JSON values one by one, equating objects whose keys differ only in order', async () => {
        const table = await createTable(jsonColumns)

        const different = await raceUnderHeldDefinitionRow(
          table.id,
          [() => insertMeta(table, { a: 1 }), () => insertMeta(table, { a: 1, b: 2 })],
          { onDefinitionRow: 2, onValueLock: 0 }
        )
        expect(fulfilled(different)).toBe(2)

        const reordered = await raceUnderHeldDefinitionRow(
          table.id,
          [
            () => insertMeta(table, { x: 1, y: [1, 2] }),
            () => insertMeta(table, { y: [1, 2], x: 1 }),
          ],
          { onDefinitionRow: 1, onValueLock: 1 }
        )
        expect(fulfilled(reordered)).toBe(1)
        expect(await storedCount(table.id, { meta: { x: 1 } })).toBe(1)
      })
    })
  })

  describe('batch unique check across many values', () => {
    /** Seeds `cells` at positions 0.., which the conflict messages report one-based. */
    const seedAt = (tableId: string, cells: RowData[]) =>
      seedRows(
        tableId,
        cells.map((data, position) => ({
          id: `${tableId}-${position}`,
          data,
          orderKey: `a${position}`,
          position,
        }))
      )

    /**
     * Index and sequential scans this backend has counted on `user_table_rows`, by relation. The
     * counters are the backend's unflushed statistics, which can still hold scans from earlier
     * transactions on the same pooled connection, so callers diff two readings.
     */
    async function rowScans(trx: DbTransaction): Promise<Map<string, number>> {
      const scans = await trx.execute<{ relname: string; scans: number }>(sql`
        SELECT c.relname, pg_stat_get_xact_numscans(c.oid)::int AS scans
        FROM pg_class c
        WHERE c.oid = 'user_table_rows'::regclass
          OR c.oid IN (SELECT indexrelid FROM pg_index WHERE indrelid = 'user_table_rows'::regclass)`)
      return new Map(scans.map((row) => [row.relname, row.scans]))
    }

    /** Runs the check in a transaction and returns its result with the scans the check alone ran. */
    const checkWithScans = (table: TableDefinition, rows: RowData[]) =>
      db.transaction(async (trx) => {
        // A parallel worker's scans are not counted in the leader's transaction statistics.
        await trx.execute(sql`SET LOCAL max_parallel_workers_per_gather = 0`)
        const before = await rowScans(trx)
        const result = await checkBatchUniqueConstraintsDb(table.id, rows, table.schema, trx)
        const scans: Record<string, number> = {}
        for (const [relname, count] of await rowScans(trx)) {
          const ran = count - (before.get(relname) ?? 0)
          if (ran > 0) scans[relname] = ran
        }
        return { result, scans }
      })

    it('reports stored and in-batch conflicts across every probe group', async () => {
      const table = await createTable([
        { id: 'email', name: 'email', type: 'string', unique: true },
        { id: 'meta', name: 'meta', type: 'json', unique: true },
      ])
      await seedAt(table.id, [
        { email: 'first@example.test' },
        { email: 'middle@example.test' },
        { email: 'last@example.test' },
        { meta: { a: 1, b: 2 } },
        { meta: [1, 2] },
      ])
      const rows: RowData[] = Array.from({ length: 260 }, (_, i) => ({
        email: `new-${i}@example.test`,
      }))
      rows[0] = { email: 'new-0@example.test', meta: { b: 2, a: 1 } }
      rows[1] = { email: 'new-1@example.test', meta: { a: 1 } }
      rows[2] = { email: 'new-2@example.test', meta: [2, 1] }
      rows[3] = { email: 'first@example.test', meta: [1, 2] }
      rows[7] = { email: null }
      rows[8] = {}
      rows[130] = { email: 'middle@example.test' }
      rows[200] = { email: 'new-5@example.test' }
      rows[259] = { email: 'last@example.test' }

      expect((await checkWithScans(table, rows)).result).toEqual({
        valid: false,
        errors: [
          {
            row: 0,
            errors: [
              'Column "meta" must be unique. Value "[object Object]" already exists in row 4',
            ],
          },
          {
            row: 3,
            errors: [
              'Column "email" must be unique. Value "first@example.test" already exists in row 1',
              'Column "meta" must be unique. Value "1,2" already exists in row 5',
            ],
          },
          {
            row: 130,
            errors: [
              'Column "email" must be unique. Value "middle@example.test" already exists in row 2',
            ],
          },
          {
            row: 200,
            errors: [
              'Column "email" must be unique. Value "new-5@example.test" duplicates row 6 in batch',
            ],
          },
          {
            row: 259,
            errors: [
              'Column "email" must be unique. Value "last@example.test" already exists in row 3',
            ],
          },
        ],
      })
    })

    it('matches an expiration by instant in one pass over the table', async () => {
      const table = await createTable([
        { id: 'expires', name: 'expires', type: 'ttl', unique: true },
      ])
      await seedAt(table.id, [{ expires: '2024-01-31T00:00:00-00:00' }])
      const rows: RowData[] = Array.from({ length: 30 }, (_, i) => ({
        expires: `2025-01-${String(i + 1).padStart(2, '0')}T00:00:00-00:00`,
      }))
      rows[27] = { expires: '2024-01-31T01:00:00+01:00' }
      rows[28] = { expires: null }

      const { result, scans } = await checkWithScans(table, rows)

      expect(result).toEqual({
        valid: false,
        errors: [
          {
            row: 27,
            errors: [
              'Column "expires" must be unique. Value "2024-01-31T01:00:00+01:00" already exists in row 1',
            ],
          },
        ],
      })
      expect(Object.values(scans).reduce((sum, count) => sum + count, 0)).toBe(1)
    })

    it('probes the containment index once per value on a large table', async () => {
      const table = await createTable([
        { id: 'email', name: 'email', type: 'string', unique: true },
      ])
      await control`INSERT INTO user_table_rows (id, table_id, workspace_id, data, position, order_key)
        SELECT ${table.id}::text || '-' || i, ${table.id}, ${workspaceId},
          jsonb_build_object('email', 'stored-' || i || '@example.test'), i, 'a' || i
        FROM generate_series(0, 39999) AS i`
      try {
        await control`ANALYZE user_table_rows`
        const rows: RowData[] = Array.from({ length: 260 }, (_, i) => ({
          email: i % 10 === 0 ? `stored-${i * 100}@example.test` : `new-${i}@example.test`,
        }))

        const { result, scans } = await checkWithScans(table, rows)

        expect(result.errors).toHaveLength(26)
        expect(scans).toEqual({ user_table_rows_tenant_data_gin_idx: 260 })
      } finally {
        await control`DELETE FROM user_table_rows WHERE table_id = ${table.id}`
      }
    }, 60_000)
  })

  describe('writers validate against the live schema, not their snapshot', () => {
    const columns: ColumnDefinition[] = [
      { id: 'key', name: 'key', type: 'string', unique: true },
      { id: 'email', name: 'email', type: 'string' },
      { id: 'note', name: 'note', type: 'string' },
    ]

    /** A table whose `k1`/`k2` rows hold distinct emails and filled notes, and its snapshot. */
    async function seededTable() {
      const table = await createTable(columns)
      await seedRows(table.id, [
        {
          id: `${table.id}-1`,
          data: { key: 'k1', email: 'dup@example.test', note: 'n' },
          orderKey: 'a0',
        },
        {
          id: `${table.id}-2`,
          data: { key: 'k2', email: 'b@example.test', note: 'n' },
          orderKey: 'a1',
        },
      ])
      return table
    }

    type StaleWrite = (table: TableDefinition, row: RowData) => Promise<unknown>

    const rows = (table: TableDefinition, data: RowData[]) => ({
      tableId: table.id,
      workspaceId,
      rows: data,
      secretProvenance: undefined,
      capabilityGovernedUserId: null,
      capabilityGovernedHoldsGrants: false,
    })

    /**
     * One entry per row writer. Each writes `row`, a new row (`key: 'k3'`) or a patch to row `k2`,
     * holding the snapshot it was handed.
     */
    const writers: Array<[string, StaleWrite]> = [
      [
        'insertRow',
        (table, row) =>
          insertRow(
            {
              tableId: table.id,
              workspaceId,
              data: { key: 'k3', ...row },
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          ),
      ],
      [
        'batchInsertRows',
        (table, row) =>
          batchInsertRows(rows(table, [{ key: 'k3', ...row }]), table, 'stale-schema'),
      ],
      [
        'bulkInsertImportBatch',
        (table, row) =>
          bulkInsertImportBatch(
            { tableId: table.id, workspaceId, rows: [{ key: 'k3', ...row }], startPosition: 2 },
            table,
            'stale-schema'
          ),
      ],
      [
        'replaceTableRows',
        (table, row) =>
          replaceTableRows(
            rows(table, [
              { key: 'k1', email: 'dup@example.test', note: 'n' },
              { key: 'k3', ...row },
            ]),
            table,
            'stale-schema'
          ),
      ],
      [
        'upsertRow',
        (table, row) =>
          upsertRow(
            {
              tableId: table.id,
              workspaceId,
              data: { key: 'k3', ...row },
              conflictTarget: 'key',
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          ),
      ],
      [
        'updateRow',
        (table, row) =>
          updateRow(
            {
              tableId: table.id,
              rowId: `${table.id}-2`,
              workspaceId,
              data: row,
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          ),
      ],
      [
        'batchUpdateRows',
        (table, row) =>
          batchUpdateRows(
            {
              tableId: table.id,
              workspaceId,
              updates: [{ rowId: `${table.id}-2`, data: row }],
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          ),
      ],
      [
        'updateRowsByFilter',
        (table, row) =>
          updateRowsByFilter(
            table,
            {
              filter: { key: 'k2' },
              data: row,
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            'stale-schema'
          ),
      ],
      [
        'updateRowsByFilter with a limit',
        (table, row) =>
          updateRowsByFilter(
            table,
            {
              filter: { key: 'k2' },
              data: row,
              limit: 1,
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            'stale-schema'
          ),
      ],
    ]

    async function countRows(
      tableId: string,
      where: 'email-dup' | 'email-c' | 'note-empty' | 'note-restored'
    ) {
      const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
        FROM user_table_rows WHERE table_id = ${tableId} AND ${
          where === 'email-dup'
            ? control`data->>'email' = 'dup@example.test'`
            : where === 'email-c'
              ? control`data->>'email' = 'c@example.test'`
              : where === 'note-empty'
                ? control`data->>'note' IS NULL`
                : control`data->>'note' = 'restored'`
        }`
      return count
    }

    it.each(writers)(
      '%s rejects a duplicate in a column made unique since its snapshot',
      async (_, write) => {
        const table = await seededTable()
        await updateColumnConstraints(
          { tableId: table.id, columnName: 'email', unique: true },
          'stale-schema'
        )

        await expect(write(table, { email: 'dup@example.test', note: 'n' })).rejects.toThrow(
          /must be unique|would violate uniqueness/
        )
        expect(await countRows(table.id, 'email-dup')).toBe(1)
      }
    )

    it.each(writers)(
      '%s rejects an empty cell in a column made required since its snapshot',
      async (_, write) => {
        const table = await seededTable()
        await updateColumnConstraints(
          { tableId: table.id, columnName: 'note', required: true },
          'stale-schema'
        )

        await expect(write(table, { email: 'c@example.test', note: null })).rejects.toThrow(
          /Missing required field/
        )
        expect(await countRows(table.id, 'note-empty')).toBe(0)
      }
    )

    it.each(writers)('%s drops a cell of a column deleted since its snapshot', async (_, write) => {
      const table = await seededTable()
      await deleteColumn({ tableId: table.id, columnName: 'note' }, 'stale-schema')

      await write(table, { email: 'c@example.test', note: 'restored' })
      expect(await countRows(table.id, 'note-restored')).toBe(0)
    })

    it.each([
      [
        'updateRow',
        (table: TableDefinition, rowId: string) =>
          updateRow(
            {
              tableId: table.id,
              rowId,
              workspaceId,
              data: { out: null },
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          ),
      ],
      [
        'batchUpdateRows',
        (table: TableDefinition, rowId: string) =>
          batchUpdateRows(
            {
              tableId: table.id,
              workspaceId,
              updates: [{ rowId, data: { out: null } }],
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          ),
      ],
    ])('%s clears the run of a workflow output added since its snapshot', async (_, write) => {
      const table = await createTable([
        { id: 'name', name: 'name', type: 'string' },
        { id: 'out', name: 'out', type: 'string', workflowGroupId: 'group-1' },
      ])
      await control`UPDATE user_table_definitions SET schema = jsonb_set(schema, '{workflowGroups}',
        ${control.json([
          {
            id: 'group-1',
            workflowId: 'workflow-1',
            outputs: [{ blockId: 'b', path: 'p', columnName: 'out' }],
          },
        ])}) WHERE id = ${table.id}`
      const stale: TableDefinition = {
        ...table,
        schema: { columns: textColumns('name', 'out') },
      }
      const rowId = `${table.id}-a`
      await seedRows(table.id, [{ id: rowId, data: { name: 'a', out: 'done' }, orderKey: 'a0' }])
      await control`INSERT INTO table_row_executions (table_id, row_id, group_id, status, workflow_id)
        VALUES (${table.id}, ${rowId}, 'group-1', 'completed', 'workflow-1')`

      await write(stale, rowId)

      const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
        FROM table_row_executions WHERE row_id = ${rowId}`
      expect(count).toBe(0)
    })

    /** A table whose `code` column is text, and a snapshot from when it was a number. */
    async function retypedTable(): Promise<{ table: TableDefinition; stale: TableDefinition }> {
      const table = await createTable([
        { id: 'key', name: 'key', type: 'string', unique: true },
        { id: 'code', name: 'code', type: 'string' },
        { id: 'filler', name: 'filler', type: 'string' },
      ])
      await seedRows(table.id, [
        { id: `${table.id}-2`, data: { key: 'k2', filler: '' }, orderKey: 'a0' },
      ])
      const stale: TableDefinition = {
        ...table,
        schema: {
          columns: table.schema.columns.map((column) =>
            column.id === 'code' ? { ...column, type: 'number' as const } : column
          ),
        },
      }
      return { table, stale }
    }

    /** Writes `row` (a new row, or a patch to row `k2`) through each writer holding `stale`. */
    const retypeWriters: Array<
      [string, (table: TableDefinition, row: RowData) => Promise<unknown>]
    > = [
      [
        'insertRow',
        (table, row) =>
          insertRow(
            {
              tableId: table.id,
              workspaceId,
              data: { key: 'k3', ...row },
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'retype'
          ),
      ],
      [
        'upsertRow',
        (table, row) =>
          upsertRow(
            {
              tableId: table.id,
              workspaceId,
              data: { key: 'k3', ...row },
              conflictTarget: 'key',
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'retype'
          ),
      ],
      [
        'bulkInsertImportBatch',
        (table, row) =>
          bulkInsertImportBatch(
            { tableId: table.id, workspaceId, rows: [{ key: 'k3', ...row }], startPosition: 1 },
            table,
            'retype'
          ),
      ],
      [
        'updateRow',
        (table, row) =>
          updateRow(
            {
              tableId: table.id,
              rowId: `${table.id}-2`,
              workspaceId,
              data: row,
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'retype'
          ),
      ],
      [
        'batchUpdateRows',
        (table, row) =>
          batchUpdateRows(
            {
              tableId: table.id,
              workspaceId,
              updates: [{ rowId: `${table.id}-2`, data: row }],
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'retype'
          ),
      ],
    ]

    it.each(retypeWriters)(
      '%s stores the value it was sent in a column retyped since its snapshot',
      async (_, write) => {
        const { table, stale } = await retypedTable()

        await write(stale, { code: '007' })

        const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
          FROM user_table_rows WHERE table_id = ${table.id} AND data->'code' = '"007"'`
        expect(count).toBe(1)
      }
    )

    it.each(retypeWriters)(
      '%s refuses a row a retype since its snapshot grows past the size limit',
      async (writer, write) => {
        const { table, stale } = await retypedTable()
        // Exactly at the limit with `code` a number; the live text column stores it with quotes.
        const inserting = writer !== 'updateRow' && writer !== 'batchUpdateRows'
        const shape = (filler: string) =>
          inserting ? { key: 'k3', code: 7, filler } : { key: 'k2', filler, code: 7 }
        const filler = 'x'.repeat(
          getMaxRowSizeBytes() - Buffer.byteLength(JSON.stringify(shape('')))
        )

        await expect(write(stale, { code: 7, filler })).rejects.toThrow(/Row size exceeds limit/)
        const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
          FROM user_table_rows WHERE table_id = ${table.id} AND data->>'code' = '7'`
        expect(count).toBe(0)
      }
    )

    it('fires the insert trigger of a batch insert with the column names of the live schema', async () => {
      const table = await seededTable()
      const stale: TableDefinition = {
        ...table,
        schema: {
          columns: table.schema.columns.map((column) =>
            column.id === 'note' ? { ...column, name: 'old_note' } : column
          ),
        },
      }
      tableTriggerMockFns.mockFireTableTrigger.mockClear()

      await batchInsertRows(
        {
          tableId: table.id,
          workspaceId,
          rows: [{ key: 'k3', note: 'n' }],
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        stale,
        'stale-schema'
      )

      const [trigger] = tableTriggerMockFns.mockFireTableTrigger.mock.calls
      const schema = trigger?.[6] as { columns: ColumnDefinition[] }
      expect(schema.columns.map((column) => column.name)).toContain('note')
    })

    it('does not count a legacy unique column named after an object prototype key as patched', async () => {
      const table = await createTable([
        { name: 'constructor', type: 'string', unique: true },
        { id: 'note', name: 'note', type: 'string' },
      ])
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { constructor: 'a', note: 'n' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { constructor: 'b', note: 'n' }, orderKey: 'a1' },
      ])

      const result = await updateRowsByFilter(
        table,
        {
          filter: { note: 'n' },
          data: { note: 'patched' },
          // The limited path: the paged one skips rows created after its JS-clock cutoff.
          limit: 10,
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        'prototype-key'
      )

      expect(result.affectedCount).toBe(2)
    })

    it('does not count a required legacy column named after a prototype key as supplied', async () => {
      const table = await createTable([
        { name: 'constructor', type: 'string', required: true },
        { id: 'note', name: 'note', type: 'string' },
      ])
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { constructor: 'a', note: 'n' }, orderKey: 'a0' },
      ])

      const result = await updateRowsByFilter(
        table,
        {
          filter: { note: 'n' },
          data: { note: 'patched' },
          limit: 10,
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        'prototype-key'
      )

      expect(result.affectedCount).toBe(1)
    })

    it('replaces rows that leave a unique legacy column named after a prototype key empty', async () => {
      const table = await createTable([
        { name: 'constructor', type: 'string', unique: true },
        { id: 'note', name: 'note', type: 'string' },
      ])

      await replaceTableRows(
        {
          tableId: table.id,
          workspaceId,
          rows: [{ note: 'a' }, { note: 'b' }],
          secretProvenance: undefined,
        },
        table,
        'prototype-key'
      )

      const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
        FROM user_table_rows WHERE table_id = ${table.id}`
      expect(count).toBe(2)
    })

    it('refuses an upsert missing its conflict target named after a prototype key', async () => {
      const table = await createTable([
        { name: 'constructor', type: 'string', unique: true },
        { id: 'note', name: 'note', type: 'string' },
      ])

      await expect(
        upsertRow(
          {
            tableId: table.id,
            workspaceId,
            data: { note: 'a' },
            conflictTarget: 'constructor',
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'prototype-key'
        )
      ).rejects.toThrow(/requires a value for the conflict target/)
    })

    it('refuses a bulk update writing one value to rows of a column made unique since its snapshot', async () => {
      const table = await seededTable()
      await updateColumnConstraints(
        { tableId: table.id, columnName: 'email', unique: true },
        'stale-schema'
      )

      await expect(
        updateRowsByFilter(
          table,
          {
            filter: { note: 'n' },
            data: { email: 'same@example.test' },
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          'stale-schema'
        )
      ).rejects.toThrow(/would violate uniqueness/)
      expect(await countRows(table.id, 'email-dup')).toBe(1)
    })

    it('refuses an upsert on a column no longer unique since its snapshot', async () => {
      const table = await seededTable()
      await updateColumnConstraints(
        { tableId: table.id, columnName: 'key', unique: false },
        'stale-schema'
      )

      await expect(
        upsertRow(
          {
            tableId: table.id,
            workspaceId,
            data: { key: 'k2', email: 'c@example.test', note: 'n' },
            conflictTarget: 'key',
            secretProvenance: undefined,
            capabilityGovernedUserId: null,
            capabilityGovernedHoldsGrants: false,
          },
          table,
          'stale-schema'
        )
      ).rejects.toThrow(/requires at least one unique column/)
      const [row] = await control<{ email: string }[]>`SELECT data->>'email' AS email
        FROM user_table_rows WHERE id = ${`${table.id}-2`}`
      expect(row.email).toBe('b@example.test')
    })

    /**
     * Holds the table's schema lock exclusively in a transaction that marks `email` unique, starts
     * `write`, and commits only once `write` is seen waiting on the lock, then settles as `write` does.
     */
    async function writeDuringUniqueChange(
      table: TableDefinition,
      write: () => Promise<unknown>
    ): Promise<unknown> {
      const schemaLockKey = `user_table_schema:${table.id}`
      const holder = await control.reserve()
      try {
        await holder`BEGIN`
        await holder`SELECT pg_advisory_xact_lock(hashtextextended(${schemaLockKey}, 0))`
        await holder`UPDATE user_table_definitions
          SET schema = jsonb_set(schema, '{columns,1,unique}', 'true')
          WHERE id = ${table.id}`
        const pending = write()
        const settled = pending.then(
          () => 'fulfilled',
          () => 'rejected'
        )

        await untilSchemaLockWaiters(table.id, 1)
        expect(await Promise.race([settled, sleep(50).then(() => 'pending')])).toBe('pending')

        await holder`COMMIT`
        return await pending
      } finally {
        await holder`ROLLBACK`.catch(() => {})
        holder.release()
      }
    }

    /**
     * Holds the table's schema lock exclusively, starts `write`, and commits once `write` is seen
     * waiting on it and `holdMs` more has passed. Settles as `write` does.
     */
    async function writeBehindSchemaLock(
      table: TableDefinition,
      holdMs: number,
      write: () => Promise<unknown>
    ): Promise<unknown> {
      const holder = await control.reserve()
      try {
        await holder`BEGIN`
        await holder`SELECT pg_advisory_xact_lock(hashtextextended(${`user_table_schema:${table.id}`}, 0))`
        const pending = write()
        pending.catch(() => {})
        await untilSchemaLockWaiters(table.id, 1)
        await sleep(holdMs)
        await holder`COMMIT`
        return await pending
      } finally {
        await holder`ROLLBACK`.catch(() => {})
        holder.release()
      }
    }

    it.each([
      [
        'insertRow, which sets a 3 s lock timeout',
        (table: TableDefinition) =>
          insertRow(
            {
              tableId: table.id,
              workspaceId,
              data: { key: 'k3', email: 'c@example.test' },
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'long-schema-change'
          ),
      ],
      [
        'updateRow, which sets none',
        (table: TableDefinition) =>
          updateRow(
            {
              tableId: table.id,
              rowId: `${table.id}-2`,
              workspaceId,
              data: { email: 'c@example.test' },
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'long-schema-change'
          ),
      ],
    ])(
      '%s waits out a schema change held past the lock timeout',
      async (_, write) => {
        const table = await seededTable()

        await expect(writeBehindSchemaLock(table, 3_500, () => write(table))).resolves.toBeDefined()
        expect(await countRows(table.id, 'email-c')).toBe(1)
      },
      15_000
    )

    it('bounds the schema-lock wait by the statement timeout', async () => {
      const table = await seededTable()

      await expect(
        writeBehindSchemaLock(table, 1_500, () =>
          db.transaction((trx) => lockLiveTableSchema(trx, table, { statementMs: 300 }))
        )
      ).rejects.toMatchObject({ cause: { code: '55P03' } })
    })

    it('leaves the lock timeout the transaction set for the locks after the guard', async () => {
      const table = await seededTable()

      const lockTimeout = await db.transaction(async (trx) => {
        await lockLiveTableSchema(trx, table, {})
        const [{ setting }] = await trx.execute<{ setting: string }>(
          sql`SELECT current_setting('lock_timeout') AS setting`
        )
        return setting
      })
      expect(lockTimeout).toBe('3s')
    })

    it('waits for a schema change in flight and then writes against it', async () => {
      const table = await seededTable()

      await expect(
        writeDuringUniqueChange(table, () =>
          insertRow(
            {
              tableId: table.id,
              workspaceId,
              data: { key: 'k3', email: 'dup@example.test' },
              secretProvenance: undefined,
              capabilityGovernedUserId: null,
              capabilityGovernedHoldsGrants: false,
            },
            table,
            'stale-schema'
          )
        )
      ).rejects.toThrow(/must be unique/)
      expect(await countRows(table.id, 'email-dup')).toBe(1)
    })
  })

  describe.skipIf(!bumpsAtCommit || !logsRowChanges)('a held definition row', () => {
    it('lets every row write path commit while another session holds the definition row', async () => {
      const table = await createTable([
        { id: 'key', name: 'key', type: 'string', unique: true },
        { id: 'name', name: 'name', type: 'string' },
      ])
      const versionBefore = await rowsVersion(table.id)
      const rowIdByKey = async (key: string) => {
        const [row] = await control<{ id: string }[]>`SELECT id FROM user_table_rows
          WHERE table_id = ${table.id} AND data->>'key' = ${key}`
        return row.id
      }
      const writes: Array<[string, () => Promise<unknown>]> = [
        [
          'insert',
          () =>
            insertRow(
              {
                tableId: table.id,
                workspaceId,
                data: { key: 'a', name: 'a' },
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'held-insert'
            ),
        ],
        [
          'batch insert',
          () =>
            batchInsertRows(
              {
                tableId: table.id,
                workspaceId,
                rows: [
                  { key: 'b', name: 'b' },
                  { key: 'c', name: 'c' },
                ],
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'held-batch-insert'
            ),
        ],
        [
          'upsert',
          () =>
            upsertRow(
              {
                tableId: table.id,
                workspaceId,
                data: { key: 'd', name: 'd' },
                conflictTarget: 'key',
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'held-upsert'
            ),
        ],
        [
          'upsert of an existing key',
          () =>
            upsertRow(
              {
                tableId: table.id,
                workspaceId,
                data: { key: 'd', name: 'd2' },
                conflictTarget: 'key',
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'held-upsert-existing'
            ),
        ],
        [
          'update by id',
          async () =>
            updateRow(
              {
                tableId: table.id,
                rowId: await rowIdByKey('a'),
                workspaceId,
                data: { name: 'a2' },
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'held-update'
            ),
        ],
        [
          'update by filter',
          () =>
            updateRowsByFilter(
              table,
              {
                filter: { name: 'b' },
                data: { name: 'b2' },
                limit: 10,
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              'held-update-by-filter'
            ),
        ],
        [
          'delete by filter',
          () => deleteRowsByFilter(table, { filter: { name: 'c' } }, 'held-delete-by-filter'),
        ],
        [
          'replace',
          () =>
            replaceTableRows(
              {
                tableId: table.id,
                workspaceId,
                rows: [{ key: 'x', name: 'x' }],
                secretProvenance: undefined,
              },
              table,
              'held-replace'
            ),
        ],
      ]

      const holder = await control.reserve()
      const elapsedMs: Record<string, number> = {}
      try {
        await holder`BEGIN`
        await holder`SELECT 1 FROM user_table_definitions WHERE id = ${table.id} FOR NO KEY UPDATE`
        for (const [name, write] of writes) {
          const started = Date.now()
          await write()
          elapsedMs[name] = Date.now() - started
        }
      } finally {
        await holder`ROLLBACK`.catch(() => {})
        holder.release()
      }

      for (const [name] of writes) expect(elapsedMs[name], name).toBeLessThan(2_000)
      const [{ count }] = await control<{ count: number }[]>`SELECT count(*)::int AS count
        FROM user_table_rows WHERE table_id = ${table.id}`
      expect(count).toBe(1)
      expect((await getTableById(table.id))?.rowCount).toBe(count)
      // One log entry per write, except replace, which logs its DELETE and its INSERT.
      expect(await rowsVersion(table.id)).toBe(versionBefore + writes.length + 1)
    })
  })

  describe('inserts without a table-wide lock', () => {
    const insertName = (table: TableDefinition, name: string, placement = {}) =>
      insertRow(
        {
          tableId: table.id,
          workspaceId,
          data: { name },
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          ...placement,
        },
        table,
        'lockless-insert'
      )
    const batchInsertNames = (table: TableDefinition, names: string[]) =>
      batchInsertRows(
        {
          tableId: table.id,
          workspaceId,
          rows: names.map((name) => ({ name })),
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        table,
        'lockless-batch'
      )
    const orderedNames = async (tableId: string) =>
      (
        await control<{ name: string }[]>`
          SELECT data->>'name' AS name FROM user_table_rows
          WHERE table_id = ${tableId} ORDER BY order_key, id`
      ).map((row) => row.name)

    it('orders rows by order_key in byte order, the order fractional keys are minted in', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { name: 'a0' }, orderKey: 'a0' },
        { id: `${table.id}-z`, data: { name: 'Zz' }, orderKey: 'Zz' },
      ])

      // Bytewise `Z` (0x5A) precedes `a` (0x61); a locale collation would put 'a0' first.
      expect(await orderedNames(table.id)).toEqual(['Zz', 'a0'])
    })

    it('lets every insert path commit while another transaction holds the retired row-order lock', async () => {
      const table = await createTable([
        { id: 'name', name: 'name', type: 'string' },
        { id: 'key', name: 'key', type: 'string', unique: true },
      ])
      await seedRows(table.id, [{ id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' }])
      const writes: Array<[string, () => Promise<unknown>]> = [
        ['append', () => insertName(table, 'b')],
        ['at a position', () => insertName(table, 'c', { position: 0 })],
        ['after a row', () => insertName(table, 'd', { afterRowId: `${table.id}-a` })],
        ['batch', () => batchInsertNames(table, ['e', 'f'])],
        [
          'upsert',
          () =>
            upsertRow(
              {
                tableId: table.id,
                workspaceId,
                data: { name: 'g', key: 'g' },
                conflictTarget: 'key',
                secretProvenance: undefined,
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              },
              table,
              'lockless-upsert'
            ),
        ],
        [
          'import with a new column',
          () =>
            importAppendRows(
              table,
              [{ name: 'extra', type: 'string' }],
              [{ name: 'h', extra: 'x' }],
              {
                workspaceId,
                requestId: 'lockless-import',
                capabilityGovernedUserId: null,
                capabilityGovernedHoldsGrants: false,
              }
            ),
        ],
      ]

      const holder = await control.reserve()
      const elapsedMs: Record<string, number> = {}
      try {
        await holder`BEGIN`
        await holder`SELECT pg_advisory_xact_lock(hashtextextended(${`user_table_rows_pos:${table.id}`}, 0))`
        for (const [name, write] of writes) {
          const started = Date.now()
          await write()
          elapsedMs[name] = Date.now() - started
        }
      } finally {
        await holder`ROLLBACK`.catch(() => {})
        holder.release()
      }

      for (const [name] of writes) expect(elapsedMs[name], name).toBeLessThan(2_000)
      expect((await orderedNames(table.id)).length).toBe(8)
    })

    it('gives appends that read the same last key distinct keys, keeping each batch together', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [{ id: `${table.id}-a`, data: { name: 'seed' }, orderKey: 'a0' }])
      const batches = Array.from({ length: 4 }, (_, b) =>
        Array.from({ length: 5 }, (_, i) => `batch${b}-${i}`)
      )
      const singles = Array.from({ length: 4 }, (_, i) => `single${i}`)

      // Every writer reads the table's last key before its row write waits on the held definition
      // row, so all of them mint from the same `a0`.
      const results = await raceUnderHeldDefinitionRow(
        table.id,
        [
          ...batches.map((names) => () => batchInsertNames(table, names)),
          ...singles.map((name) => () => insertName(table, name)),
        ],
        { onDefinitionRow: batches.length + singles.length, onValueLock: 0 }
      )

      expect(results.filter((result) => result.status === 'rejected')).toEqual([])
      const [{ keys, distinct }] = await control<{ keys: number; distinct: number }[]>`
        SELECT count(*)::int AS keys, count(DISTINCT order_key)::int AS distinct
        FROM user_table_rows WHERE table_id = ${table.id}`
      expect(distinct).toBe(keys)
      const names = await orderedNames(table.id)
      expect(names[0]).toBe('seed')
      for (const batch of batches) {
        const at = names.indexOf(batch[0])
        expect(names.slice(at, at + batch.length)).toEqual(batch)
      }
    })

    it('inserts at a position between two rows that share a key', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [
        { id: `${table.id}-0`, data: { name: 'a' }, orderKey: 'a0' },
        { id: `${table.id}-1`, data: { name: 'b' }, orderKey: 'a1' },
        { id: `${table.id}-2`, data: { name: 'c' }, orderKey: 'a1' },
        { id: `${table.id}-3`, data: { name: 'd' }, orderKey: 'a2' },
      ])

      await insertName(table, 'new', { position: 2 })

      const names = await orderedNames(table.id)
      expect(names.indexOf('new')).toBe(3)
      expect(names.at(-1)).toBe('d')
    })

    it('appends a row whose requested position is past the last row', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [
        { id: `${table.id}-0`, data: { name: 'a' }, orderKey: 'a0' },
        { id: `${table.id}-1`, data: { name: 'b' }, orderKey: 'a1' },
      ])

      await insertName(table, 'new', { position: 10 })

      expect(await orderedNames(table.id)).toEqual(['a', 'b', 'new'])
    })

    it('leaves only the later row set when two replaces run concurrently', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [{ id: `${table.id}-old`, data: { name: 'old' }, orderKey: 'a0' }])
      const replaceWith = (names: string[]) =>
        replaceTableRows(
          {
            tableId: table.id,
            workspaceId,
            rows: names.map((name) => ({ name })),
            secretProvenance: undefined,
          },
          table,
          'concurrent-replace'
        )

      const results = await Promise.allSettled([
        replaceWith(['x1', 'x2']),
        replaceWith(['y1', 'y2']),
      ])

      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
      expect([
        ['x1', 'x2'],
        ['y1', 'y2'],
      ]).toContainEqual(await orderedNames(table.id))
    })
  })

  describe.skipIf(!bumpsAtCommit)('rows_version', () => {
    it('advances once for a transaction that edits cells across several statements', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { name: 'b' }, orderKey: 'a1' },
      ])
      const before = await rowsVersion(table.id)

      await control.begin(async (tx) => {
        await tx`UPDATE user_table_rows SET data = '{"name":"a2"}' WHERE id = ${`${table.id}-a`}`
        await tx`UPDATE user_table_rows SET data = '{"name":"b2"}' WHERE id = ${`${table.id}-b`}`
        await tx`UPDATE user_table_rows SET data = '{"name":"a3"}' WHERE id = ${`${table.id}-a`}`
      })

      expect(await rowsVersion(table.id)).toBe(before + 1)
    })

    it('advances each table once for a transaction that edits rows in two tables', async () => {
      const first = await createTable(textColumns('name'))
      const second = await createTable(textColumns('name'))
      for (const table of [first, second]) {
        await seedRows(table.id, [
          { id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' },
          { id: `${table.id}-b`, data: { name: 'b' }, orderKey: 'a1' },
        ])
      }
      const [firstBefore, secondBefore] = [
        await rowsVersion(first.id),
        await rowsVersion(second.id),
      ]

      await control.begin(async (tx) => {
        await tx`UPDATE user_table_rows SET data = '{"name":"a2"}' WHERE id = ${`${first.id}-a`}`
        await tx`UPDATE user_table_rows SET data = '{"name":"a2"}' WHERE id = ${`${second.id}-a`}`
        await tx`UPDATE user_table_rows SET data = '{"name":"b2"}' WHERE id = ${`${first.id}-b`}`
        await tx`UPDATE user_table_rows SET order_key = 'a2' WHERE id = ${`${second.id}-b`}`
      })

      expect(await rowsVersion(first.id)).toBe(firstBefore + 1)
      expect(await rowsVersion(second.id)).toBe(secondBefore + 1)
    })

    it('advances once for a transaction that reorders rows across several statements', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { name: 'b' }, orderKey: 'a1' },
      ])
      const before = await rowsVersion(table.id)

      await control.begin(async (tx) => {
        await tx`UPDATE user_table_rows SET order_key = 'a2' WHERE id = ${`${table.id}-a`}`
        await tx`UPDATE user_table_rows SET order_key = 'Zz' WHERE id = ${`${table.id}-b`}`
      })

      expect(await rowsVersion(table.id)).toBe(before + 1)
    })

    it('advances once for a service cell edit that also writes executions and provenance', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [{ id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' }])
      const before = await rowsVersion(table.id)

      await updateRow(
        {
          tableId: table.id,
          rowId: `${table.id}-a`,
          workspaceId,
          data: { name: 'edited' },
          secretProvenance: { complete: true, columns: {} },
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          executionsPatch: {
            'group-1': {
              status: 'completed',
              executionId: generateId(),
              jobId: null,
              workflowId: 'workflow-1',
              error: null,
            },
          },
        },
        table,
        'rows-version-service-edit'
      )

      expect(await rowsVersion(table.id)).toBe(before + 1)
    })

    it('stays put for provenance-only, timestamp-only, and executions-only writes', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [{ id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' }])
      const before = await rowsVersion(table.id)

      await control`UPDATE user_table_rows SET secret_provenance_version = 1 WHERE id = ${`${table.id}-a`}`
      await control`UPDATE user_table_rows SET updated_at = now() WHERE id = ${`${table.id}-a`}`
      await control`UPDATE user_table_rows SET data = data WHERE id = ${`${table.id}-a`}`
      await updateRow(
        {
          tableId: table.id,
          rowId: `${table.id}-a`,
          workspaceId,
          data: {},
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
          executionsPatch: {
            'group-1': {
              status: 'running',
              executionId: generateId(),
              jobId: null,
              workflowId: 'workflow-1',
              error: null,
            },
          },
        },
        table,
        'rows-version-executions-only'
      )

      expect(await rowsVersion(table.id)).toBe(before)
    })

    it('lets a second writer commit while the first holds an uncommitted row edit', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [
        { id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' },
        { id: `${table.id}-b`, data: { name: 'b' }, orderKey: 'a1' },
      ])
      const before = await rowsVersion(table.id)
      const first = await control.reserve()
      const second = await control.reserve()
      try {
        await first`BEGIN`
        await first`UPDATE user_table_rows SET data = '{"name":"a2"}' WHERE id = ${`${table.id}-a`}`

        await second`BEGIN`
        await second`SET LOCAL lock_timeout = '1s'`
        await second`UPDATE user_table_rows SET data = '{"name":"b2"}' WHERE id = ${`${table.id}-b`}`
        await second`COMMIT`
        expect(await rowsVersion(table.id)).toBe(before + 1)

        await first`COMMIT`
        expect(await rowsVersion(table.id)).toBe(before + 2)
      } finally {
        await first`ROLLBACK`.catch(() => {})
        await second`ROLLBACK`.catch(() => {})
        first.release()
        second.release()
      }
    })

    it('re-keys a snapshot when a writer commits during materialization', async () => {
      const table = await createTable(textColumns('name'))
      await seedRows(table.id, [{ id: `${table.id}-a`, data: { name: 'a' }, orderKey: 'a0' }])
      const before = await rowsVersion(table.id)

      const stored = new Map<string, string>()
      let concurrentWriteDone = false
      storageServiceMockFns.mockHeadObject.mockImplementation(async (key: string) =>
        stored.has(key) ? { size: Buffer.byteLength(stored.get(key) ?? '') } : null
      )
      storageServiceMockFns.mockDeleteFile.mockImplementation(async ({ key }: { key: string }) => {
        stored.delete(key)
      })
      storageServiceMockFns.mockCreateMultipartUpload.mockImplementation(
        async ({ key }: { key: string }) => {
          let body = ''
          return {
            write: async (chunk: string) => {
              if (!concurrentWriteDone) {
                concurrentWriteDone = true
                await control`UPDATE user_table_rows SET data = '{"name":"during"}' WHERE id = ${`${table.id}-a`}`
              }
              body += chunk
            },
            complete: async () => {
              stored.set(key, body)
              return { size: Buffer.byteLength(body) }
            },
            abort: async () => {},
          }
        }
      )

      const snapshot = await getOrCreateTableSnapshot(table, 'rows-version-snapshot')

      expect(snapshot.version).toBe(before + 1)
      expect(snapshot.key).toContain(`/v${before + 1}-`)
      expect(stored.get(snapshot.key)).toContain('during')
    })
  })

  describe('keyset paging across the unkeyed tail', () => {
    /**
     * `order_key` is nullable and sorts LAST, so a seek past a keyed anchor has to reach the keyed
     * rows after it and then every unkeyed row, and a compound cursor has to resume inside that
     * unkeyed tail. Both page walkers must return each row exactly once, in the table's order.
     */
    it('pages keyed rows and then the unkeyed tail exactly once, in order', async () => {
      const table = await createTable(textColumns('name'))
      const id = (suffix: string) => `${table.id}-${suffix}`
      await seedRows(table.id, [
        { id: id('k0'), data: { name: 'k0' }, orderKey: 'a3' },
        { id: id('u2'), data: { name: 'u2' }, orderKey: null },
        { id: id('k1'), data: { name: 'k1' }, orderKey: 'a1' },
        { id: id('k2'), data: { name: 'k2' }, orderKey: 'a2' },
        { id: id('u0'), data: { name: 'u0' }, orderKey: null },
        { id: id('k3'), data: { name: 'k3' }, orderKey: 'a2' },
        { id: id('k4'), data: { name: 'k4' }, orderKey: 'a0' },
        { id: id('u1'), data: { name: 'u1' }, orderKey: null },
      ])
      const expected = ['k4', 'k1', 'k2', 'k3', 'k0', 'u0', 'u1', 'u2'].map(id)

      for (const limit of [1, 2, 3]) {
        const paged: string[] = []
        let cursor: ReturnType<typeof decodeCursor> | undefined
        do {
          const page = await queryRows(
            table,
            { ...cursor, limit, includeTotal: false, withExecutions: false },
            'keyset-paging'
          )
          paged.push(...page.rows.map((row) => row.id))
          cursor = page.nextCursor ? decodeCursor(page.nextCursor) : undefined
        } while (cursor)
        expect(paged).toEqual(expected)

        const exported: string[] = []
        let after: { orderKey: string | null; id: string } | null = null
        while (true) {
          const page = await selectExportRowPage(table, after, limit)
          exported.push(...page.map((row) => row.id))
          const last = page.at(-1)
          if (!last || page.length < limit) break
          after = { orderKey: last.orderKey, id: last.id }
        }
        expect(exported).toEqual(expected)
      }
    })
  })

  describe('filters that match one column against many values', () => {
    const cells: RowData[] = [
      { v: 'a' },
      { v: 'A' },
      { v: 'q"uo\\te' },
      { v: '{x,y}' },
      { v: "it's\nü" },
      { v: 'NULL' },
      { v: '' },
      { v: '1' },
      { v: 1 },
      { v: 1.5 },
      { v: true },
      { v: null },
      { v: ['a'] },
      { v: { a: 'a' } },
      { other: 'a' },
    ]
    const operands = cells.flatMap(({ v }) => (v === undefined || typeof v === 'object' ? [] : [v]))

    it('returns exactly the rows whose cell equals a listed value, for every grammar', async () => {
      const table = await createTable(textColumns('other'))
      await seedRows(
        table.id,
        cells.map((data, i) => ({
          id: `${table.id}-${String(i).padStart(2, '0')}`,
          data,
          orderKey: `a${String(i).padStart(2, '0')}`,
        }))
      )
      const idsWhere = async (clause: ReturnType<typeof buildFilterClause>) => {
        const rows = await db.execute<{ id: string }>(
          sql`SELECT id FROM user_table_rows WHERE table_id = ${table.id} AND ${clause} ORDER BY id`
        )
        return rows.map((row) => Number(row.id.slice(-2)))
      }
      const absent = Array.from({ length: 10 }, (_, i) => `absent ${i}`)
      const lists: JsonValue[][] = [
        operands,
        [...operands, null],
        ['a', 'absent'],
        [1, '1', ...absent],
        [null, true, ...absent],
        absent,
      ]
      for (const list of lists) {
        const matching = cells.flatMap(({ v }, i) =>
          v !== undefined && list.some((value) => value === v) ? [i] : []
        )
        const eq = list.map((value) => ({ field: 'v', op: 'eq' as const, value }))
        const others = cells.map((_, i) => i).filter((i) => !matching.includes(i))
        const excluding: TablePredicate = { all: [{ field: 'v', op: 'nin', value: list }] }
        expect(await idsWhere(buildPredicateClause(excluding, 'user_table_rows', []))).toEqual(
          others
        )
        const predicates: TablePredicate[] = [
          { all: [{ field: 'v', op: 'in', value: list }] },
          { any: eq },
          { any: [{ field: 'v', op: 'in', value: list.slice(1) }, { any: eq.slice(0, 2) }] },
        ]
        for (const predicate of predicates) {
          const clause = buildPredicateClause(predicate, 'user_table_rows', [])
          expect(await idsWhere(clause)).toEqual(matching)
          expect(await idsWhere(sql`NOT (${clause})`)).toEqual(others)
        }
        expect(
          await idsWhere(
            buildFilterClause(
              { $or: list.map((v) => ({ v: { $eq: v } })) } as never,
              'user_table_rows',
              []
            )
          )
        ).toEqual(matching)
      }
      const mixed: TablePredicate = {
        any: [
          { field: 'v', op: 'in', value: ['a', 1, ...absent] },
          { field: 'other', op: 'eq', value: 'a' },
        ],
      }
      expect(await idsWhere(buildPredicateClause(mixed, 'user_table_rows', []))).toEqual([0, 8, 14])
    })

    it.each(['in', 'nin'] as const)('reads a row once however many values %s lists', async (op) => {
      const table = await createTable(textColumns('v'))
      await control`
        INSERT INTO user_table_rows (id, table_id, workspace_id, data, order_key)
        SELECT ${table.id} || '-' || n, ${table.id}, ${workspaceId}, jsonb_build_object('v', 'row' || n,
          'body', (SELECT string_agg(md5(n || '-' || g), '') FROM generate_series(1, 400) g)), 'a' || n
        FROM generate_series(1, 50) n`
      const buffersFor = (count: number) =>
        db.transaction(async (trx) => {
          await trx.execute(sql`SET LOCAL enable_bitmapscan = off`)
          const clause = buildPredicateClause(
            {
              all: [{ field: 'v', op, value: Array.from({ length: count }, (_, i) => `x${i}`) }],
            },
            'user_table_rows',
            table.schema.columns
          )
          const [row] = await trx.execute<{ 'QUERY PLAN': [{ Plan: Record<string, number> }] }>(sql`
            EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT count(*) FROM user_table_rows
            WHERE table_id = ${table.id} AND ${clause}`)
          const plan = row['QUERY PLAN'][0].Plan
          return plan['Shared Hit Blocks'] + plan['Shared Read Blocks']
        })
      const few = await buffersFor(10)
      expect(few).toBeGreaterThan(100)
      expect(await buffersFor(150)).toBeLessThan(few * 1.5)
    })

    it('stops at the limit when several long lists each match every row', async () => {
      const columns = textColumns('a', 'b', 'c')
      const table = await createTable(columns)
      await control`
        INSERT INTO user_table_rows (id, table_id, workspace_id, data, order_key)
        SELECT ${table.id} || '-' || n, ${table.id}, ${workspaceId},
          jsonb_build_object('a', 'x' || n % 10, 'b', 'x' || n % 10, 'c', 'x' || n % 10),
          lpad(n::text, 6, '0')
        FROM generate_series(1, 5000) n`
      await control`ANALYZE user_table_rows`
      const value = Array.from({ length: 10 }, (_, i) => `x${i}`)
      const clause = buildPredicateClause(
        { all: columns.map(({ name }) => ({ field: name, op: 'in', value })) },
        'user_table_rows',
        columns
      )
      const [row] = await db.execute<{ 'QUERY PLAN': [{ Plan: Record<string, number> }] }>(sql`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM user_table_rows
        WHERE table_id = ${table.id} AND ${clause} ORDER BY order_key, id LIMIT 50`)
      const plan = row['QUERY PLAN'][0].Plan
      expect(plan['Shared Hit Blocks'] + plan['Shared Read Blocks']).toBeLessThan(50)
    })
  })

  /**
   * A filter term whose list arrived empty or wrong (an upstream block that resolved to `[]` or to
   * a string) must narrow a bulk write to nothing or refuse it. Compiled as "no condition", the term
   * dropped out of the AND and the write hit every row the rest of the filter matched.
   */
  describe('filter terms that resolve to no list', () => {
    const seedStatusRows = async () => {
      const table = await createTable(textColumns('status', 'email'))
      await seedRows(table.id, [
        { id: `${table.id}-done-1`, data: { status: 'done', email: 'a@x' }, orderKey: 'a1' },
        { id: `${table.id}-done-2`, data: { status: 'done', email: 'b@x' }, orderKey: 'a2' },
        { id: `${table.id}-open`, data: { status: 'open', email: 'c@x' }, orderKey: 'a3' },
      ])
      return table
    }
    const remainingIds = async (tableId: string) =>
      (
        await db
          .select({ id: userTableRows.id })
          .from(userTableRows)
          .where(eq(userTableRows.tableId, tableId))
      )
        .map(({ id }) => id.slice(tableId.length + 1))
        .sort()

    it.each([
      ['an empty $in', { status: 'done', email: { $in: [] } }],
      ['an empty $or', { status: 'done', $or: [] }],
    ])('deletes no row for %s', async (_, filter) => {
      const table = await seedStatusRows()
      const result = await deleteRowsByFilter(table, { filter: filter as never }, 'empty-in')
      expect(result.affectedCount).toBe(0)
      expect(await remainingIds(table.id)).toEqual(['done-1', 'done-2', 'open'])
    })

    it('updates no row for an empty $in', async () => {
      const table = await seedStatusRows()
      const result = await updateRowsByFilter(
        table,
        {
          filter: { status: 'done', email: { $in: [] } },
          data: { status: 'archived' },
          secretProvenance: undefined,
          capabilityGovernedUserId: null,
          capabilityGovernedHoldsGrants: false,
        },
        'empty-in-update'
      )
      expect(result.affectedCount).toBe(0)
      const [{ archived }] = await control<{ archived: number }[]>`
        SELECT count(*)::int AS archived FROM user_table_rows
        WHERE table_id = ${table.id} AND data->>'status' = 'archived'`
      expect(archived).toBe(0)
    })

    it.each([
      ['a string $in', { status: 'done', email: { $in: 'a@x' } }],
      ['a null $nin', { status: 'done', email: { $nin: null } }],
      ['an array on a plain column', { status: 'done', email: ['a@x'] }],
      ['an operator object with no operator', { status: 'done', email: {} }],
      ['an $or alternative with no condition', { status: 'done', $or: [{}, { email: 'a@x' }] }],
    ])('refuses a delete whose filter has %s', async (_, filter) => {
      const table = await seedStatusRows()
      await expect(
        deleteRowsByFilter(table, { filter: filter as never }, 'malformed-in')
      ).rejects.toThrow(TableQueryValidationError)
      expect(await remainingIds(table.id)).toEqual(['done-1', 'done-2', 'open'])
    })
  })

  describe('bounded row reads', () => {
    /**
     * A custom sort is read once as ids and its rows fetched by id in byte-sized batches, so the
     * page must still be the view's order — ties broken by `order_key` then `id`, NULL and missing
     * cells last — across every batch boundary and from a mid-view offset. A 120-row limit drains
     * in at least two batches (the first is capped at 51 rows); an unbounded drain from the offset
     * outgrows its first id pass (205 ids) and has to read the order again from where it stopped.
     */
    it('drains a custom sort across batches in the order of the whole view', async () => {
      const table = await createTable([
        { id: 'score', name: 'score', type: 'number' },
        ...textColumns('name'),
      ])
      const fixtures = Array.from({ length: 260 }, (_, index) => {
        const data: RowData = { name: `n${index}` }
        if (index % 9 === 0) data.score = null
        else if (index % 4 !== 0) data.score = index % 5
        return {
          id: `${table.id}-${String(index).padStart(3, '0')}`,
          data,
          orderKey: index % 7 === 0 ? null : `a${index % 3}`,
        }
      })
      await seedRows(table.id, fixtures)
      const score = (row: (typeof fixtures)[number]) =>
        typeof row.data.score === 'number' ? row.data.score : null
      const expected = [...fixtures]
        .sort((left, right) => {
          const [l, r] = [score(left), score(right)]
          if (l !== r) return l === null ? 1 : r === null ? -1 : r - l
          if (left.orderKey !== right.orderKey) {
            if (left.orderKey === null) return 1
            if (right.orderKey === null) return -1
            return left.orderKey < right.orderKey ? -1 : 1
          }
          return left.id < right.id ? -1 : 1
        })
        .map((row) => row.id)

      for (const offset of [0, 37]) {
        const page = await queryRows(
          table,
          {
            sort: { score: 'desc' },
            limit: 120,
            offset,
            includeTotal: false,
            withExecutions: false,
          },
          'sorted-drain'
        )
        expect(page.rows.map((row) => row.id)).toEqual(expected.slice(offset, offset + 120))
        expect(page.nextCursor).not.toBeNull()
      }

      const rest = await queryRows(
        table,
        { sort: { score: 'desc' }, offset: 37, includeTotal: false, withExecutions: false },
        'sorted-drain'
      )
      expect(rest.rows.map((row) => row.id)).toEqual(expected.slice(37))
      expect(rest.nextCursor).toBeNull()
    })

    /**
     * The selection is applied in SQL; the response must still keep exactly the selected keys a
     * row wrote, JSON nulls included, in the caller's order rather than JSONB's key order.
     */
    it('narrows row data to the selected columns exactly as returned without a selection', async () => {
      const table = await createTable(textColumns('b', 'c', 'other'))
      const nested = { a: 'ü "q"', z: [1, { k: null }] }
      await seedRows(table.id, [
        { id: `${table.id}-0`, data: { b: null, c: nested, other: 'x' }, orderKey: 'a0' },
        { id: `${table.id}-1`, data: { other: 'only' }, orderKey: 'a1' },
      ])

      const page = await queryRows(
        table,
        {
          columnIds: new Set(['c', 'b', 'missing']),
          includeTotal: false,
          withExecutions: false,
        },
        'projection'
      )

      expect(page.rows.map((row) => JSON.stringify(row.data))).toEqual([
        JSON.stringify({ c: nested, b: null }),
        JSON.stringify({}),
      ])
    })

    /**
     * A cursor past keyed rows reads through the keyed/unkeyed `UNION ALL` seek, so both branches
     * must project alike: every page — keyed rows, then the NULL-`order_key` tail — keeps exactly
     * the selected keys.
     */
    it('projects every page read through a keyset cursor, keyed rows and unkeyed tail alike', async () => {
      const table = await createTable(textColumns('b', 'c', 'other'))
      const id = (suffix: string) => `${table.id}-${suffix}`
      await seedRows(table.id, [
        { id: id('k0'), data: { b: 'k0', c: [0], other: 'x' }, orderKey: 'a0' },
        { id: id('k1'), data: { c: { k: 1 }, other: 'x' }, orderKey: 'a1' },
        { id: id('k2'), data: { b: null, other: 'x' }, orderKey: 'a2' },
        { id: id('u0'), data: { b: 'u0', c: 'u', other: 'x' }, orderKey: null },
        { id: id('u1'), data: { other: 'only' }, orderKey: null },
      ])
      const expected = [
        [id('k0'), { c: [0], b: 'k0' }],
        [id('k1'), { c: { k: 1 } }],
        [id('k2'), { b: null }],
        [id('u0'), { c: 'u', b: 'u0' }],
        [id('u1'), {}],
      ].map(([rowId, data]) => [rowId, JSON.stringify(data)])

      for (const limit of [1, 2]) {
        const paged: string[][] = []
        let cursor: ReturnType<typeof decodeCursor> | undefined
        do {
          const page = await queryRows(
            table,
            {
              ...cursor,
              limit,
              columnIds: new Set(['c', 'b']),
              includeTotal: false,
              withExecutions: false,
            },
            'projected-keyset-paging'
          )
          paged.push(...page.rows.map((row) => [row.id, JSON.stringify(row.data)]))
          cursor = page.nextCursor ? decodeCursor(page.nextCursor) : undefined
        } while (cursor)
        expect(paged).toEqual(expected)
      }
    })

    /**
     * A sorted drain reads its order as ids and then fetches those rows in separate statements. A
     * writer that commits between the two must not leak into the page: a deleted row still counts
     * as the witness that more rows follow, and a re-scored row keeps the value it was ordered by.
     * Under READ COMMITTED the page lost its witness (a null cursor with rows left) and returned
     * rows out of order.
     */
    it('drains a custom sort in one snapshot while a writer commits between its statements', async () => {
      const table = await createTable([{ id: 'score', name: 'score', type: 'number' }])
      const id = (suffix: string) => `${table.id}-${suffix}`
      await seedRows(
        table.id,
        ['a', 'b', 'c', 'd'].map((suffix, index) => ({
          id: id(suffix),
          data: { score: 40 - index * 10 },
          orderKey: `a${index}`,
        }))
      )

      const transaction = db.transaction.bind(db)
      const spy = vi.spyOn(db, 'transaction').mockImplementation((callback, config) =>
        transaction((tx) => {
          const select = tx.select.bind(tx)
          let selects = 0
          tx.select = ((...args: Parameters<typeof select>) => {
            const builder = select(...args)
            if (++selects !== 1) return builder
            const from = builder.from.bind(builder)
            builder.from = ((source: Parameters<typeof from>[0]) => {
              const query = from(source)
              const execute = query.execute.bind(query)
              query.execute = (async (...executeArgs: Parameters<typeof execute>) => {
                const result = await execute(...executeArgs)
                await control`DELETE FROM user_table_rows WHERE id = ${id('c')}`
                await control`UPDATE user_table_rows SET data = '{"score": 0}'::jsonb WHERE id = ${id('a')}`
                return result
              }) as typeof execute
              return query
            }) as typeof from
            return builder
          }) as typeof select
          return callback(tx)
        }, config)
      )
      try {
        const page = await queryRows(
          table,
          { sort: { score: 'desc' }, limit: 2, includeTotal: false, withExecutions: false },
          'sorted-snapshot'
        )
        expect(page.rows.map((row) => [row.id, row.data.score])).toEqual([
          [id('a'), 40],
          [id('b'), 30],
        ])
        expect(page.nextCursor).not.toBeNull()
      } finally {
        spy.mockRestore()
      }
    })
  })
  describe('adding a required column', () => {
    it('accepts a new required column on a table that has rows, as the table APIs always have', async () => {
      const table = await createTable(textColumns('note'))
      await seedRows(table.id, [{ id: generateId(), data: { note: 'kept' }, orderKey: 'a0' }])
      const updated = await addTableColumn(
        table.id,
        { name: 'owner', type: 'string', required: true },
        'required-add'
      )
      expect(updated.schema.columns.find((column) => column.name === 'owner')?.required).toBe(true)
    })

    it('refuses a new required column that rows leave empty when workspace-source apply asks', async () => {
      const table = await createTable(textColumns('note'))
      await seedRows(table.id, [{ id: generateId(), data: { note: 'kept' }, orderKey: 'a0' }])
      await expect(
        addTableColumn(
          table.id,
          { name: 'owner', type: 'string', required: true },
          'required-add-source',
          { refuseEmptyRequired: true }
        )
      ).rejects.toThrow(/cannot be added as required: 1 row\(s\) would have no value/)
      expect((await getTableById(table.id))?.schema.columns.map((column) => column.name)).toEqual([
        'note',
      ])
    })

    it('adds a required column to an empty table', async () => {
      const table = await createTable(textColumns('note'))
      const updated = await addTableColumn(
        table.id,
        { name: 'owner', type: 'string', required: true },
        'required-empty'
      )
      expect(updated.schema.columns.find((column) => column.name === 'owner')?.required).toBe(true)
    })

    it('restores a deleted required column under workspace-source apply only when no row leaves it empty', async () => {
      const table = await createTable([
        { id: 'owner', name: 'owner', type: 'string', required: true },
        ...textColumns('note'),
      ])
      await seedRows(table.id, [
        { id: generateId(), data: { owner: 'ana', note: 'a' }, orderKey: 'a0' },
      ])
      await deleteColumn({ tableId: table.id, columnName: 'owner' }, 'undo-delete')
      // A row added after the delete never held the column, so an undo cannot restore it required.
      await seedRows(table.id, [{ id: generateId(), data: { note: 'b' }, orderKey: 'a1' }])
      await expect(
        addTableColumn(
          table.id,
          { id: 'owner', name: 'owner', type: 'string', required: true },
          'undo-required',
          { refuseEmptyRequired: true }
        )
      ).rejects.toThrow(/cannot be added as required/)
      const restored = await addTableColumn(
        table.id,
        { id: 'owner', name: 'owner', type: 'string' },
        'undo-optional'
      )
      expect(restored.schema.columns.find((column) => column.name === 'owner')?.required).toBe(
        false
      )
    })
  })
})
