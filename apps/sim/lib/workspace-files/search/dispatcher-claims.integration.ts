import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { describe, expect, it, vi } from 'vitest'

const database = vi.hoisted(() => ({ current: undefined as PostgresJsDatabase | undefined }))
const mocks = vi.hoisted(() => ({ batchTrigger: vi.fn() }))
vi.mock('@sim/db', () => ({
  get db() {
    if (!database.current) throw new Error('Dispatcher test database is not initialized')
    return database.current
  },
}))
vi.mock('@/lib/workspace-files/search/indexing', () => ({
  indexWorkspaceFileForSearch: vi.fn(),
  markWorkspaceFileSearchIndexFailed: vi.fn(),
}))
vi.mock('@trigger.dev/sdk', () => ({ tasks: { batchTrigger: mocks.batchTrigger } }))
vi.mock('@/lib/core/config/env-flags', () => ({ isTriggerDevEnabled: true }))
vi.mock('@/lib/core/async-jobs/region', () => ({ resolveTriggerRegion: async () => 'us-east-1' }))

import {
  FILE_SEARCH_BACKFILL_PAGE_SIZE,
  FILE_SEARCH_INDEX_DISPATCH_WORKSPACES,
  FILE_SEARCH_INDEX_MAX_OUTSTANDING,
  FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING,
} from '@/lib/workspace-files/search/constants'
import { prepareWorkspaceFileSearchDispatch } from '@/lib/workspace-files/search/dispatcher'
import {
  connection,
  migrateOwnerSearch,
  planNodes,
  type QueryPlan,
  schemaName,
  seedQueue,
  statements,
  useDispatchSchema,
} from '@/lib/workspace-files/search/dispatcher.test-helpers'

describe('workspace file search dispatch PostgreSQL deadlines', () => {
  useDispatchSchema(database, mocks)

  /** Each index, its table, and the migration whose recovery name a failed build is moved to. */
  const ownerIndexes = [
    ['file_search_chunk_owner_content_idx', 'workspace_file_search_chunk', '0403'],
    ['file_search_revision_owner_pending_idx', 'workspace_file_search_revision', '0403'],
    ['file_search_revision_owner_status_idx', 'workspace_file_search_revision', '0403'],
    ['workspace_files_search_owner_cover_idx', 'workspace_files', '0529'],
  ] as const

  async function readOwnerIndexes() {
    return connection`SELECT c.relname, i.indisvalid, i.indisready,
      pg_get_indexdef(i.indexrelid) AS definition, i.indexrelid::int AS oid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND c.relname IN ${connection(ownerIndexes.map(([name]) => name))}
      ORDER BY c.relname`
  }

  it.each(['original', 'recovery'] as const)(
    'rebuilds interrupted owner search indexes left under their %s names',
    async (location) => {
      await seedQueue('migration-replay', 2)
      await connection`INSERT INTO workspace_file_search_build (id, workspace_id, file_id)
        SELECT 'build-' || id, workspace_id, id FROM workspace_files`
      await connection`INSERT INTO workspace_file_search_chunk (build_id, workspace_id, content, ordinal)
        SELECT id, workspace_id, 'searchable', 0 FROM workspace_file_search_build`
      const expected = (await readOwnerIndexes()).map(({ oid: _oid, ...index }) => index)

      for (const [name, table, recovery] of ownerIndexes) {
        await connection`DROP INDEX CONCURRENTLY ${connection(name)}`
        await expect(
          connection`CREATE UNIQUE INDEX CONCURRENTLY ${connection(name)} ON ${connection(table)} ((1))`
        ).rejects.toMatchObject({ code: '23505' })
        if (location === 'recovery')
          await connection`ALTER INDEX ${connection(name)} RENAME TO ${connection(`${name}_failed_${recovery}`)}`
      }
      const invalid = await connection`SELECT count(*)::int AS count FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${schemaName} AND NOT i.indisvalid`
      expect(invalid[0].count).toBe(ownerIndexes.length)

      await migrateOwnerSearch()

      expect((await readOwnerIndexes()).map(({ oid: _oid, ...index }) => index)).toEqual(expected)
      const remaining = await connection`SELECT count(*)::int AS count FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${schemaName} AND NOT i.indisvalid`
      expect(remaining[0].count).toBe(0)
    }
  )

  it('preserves healthy owner search indexes when replaying the migration', async () => {
    const before = await readOwnerIndexes()
    await migrateOwnerSearch()
    expect(await readOwnerIndexes()).toEqual(before)
  })

  it('rotates a full batch of busy Projects so a later owner can dispatch', async () => {
    const projects = Array.from(
      { length: FILE_SEARCH_INDEX_DISPATCH_WORKSPACES },
      (_, index) => `busy-${String(index).padStart(3, '0')}`
    )
    for (const id of projects) await seedQueue(id, 1, 0, 'project')
    await seedQueue('later-workspace', 1)
    const holder = await connection.reserve()
    try {
      await holder`BEGIN`
      for (const id of projects)
        await holder`SELECT pg_advisory_xact_lock(hashtextextended(${`project:${id}`}, 0))`

      const first = await prepareWorkspaceFileSearchDispatch()
      const second = await prepareWorkspaceFileSearchDispatch()
      const claimed = [...first.payloads, ...second.payloads]
      expect(claimed.map((payload) => payload.workspaceId)).toEqual(['later-workspace'])
      expect(claimed[0]).not.toHaveProperty('owner')
      const [queued] =
        await connection`SELECT count(*)::int AS count FROM file_search_dispatch_queue
        WHERE entity_type = 'project'`
      expect(queued.count).toBe(projects.length)

      await holder`COMMIT`
      const resumed = await prepareWorkspaceFileSearchDispatch()
      expect(resumed.payloads.length).toBeGreaterThan(0)
      for (const payload of resumed.payloads) {
        expect(payload.owner?.entityType).toBe('project')
        expect(payload).not.toHaveProperty('workspaceId')
      }
    } finally {
      await holder`ROLLBACK`
      holder.release()
    }
  })

  it('leaves a busy Project queued without blocking unrelated workspace dispatch', async () => {
    await seedQueue('busy-project', 1, 0, 'project')
    await seedQueue('free-workspace', 1)
    const holder = await connection.reserve()
    try {
      await holder`BEGIN`
      await holder`SELECT pg_advisory_xact_lock(hashtextextended('project:busy-project', 0))`
      const result = await prepareWorkspaceFileSearchDispatch()
      expect(result.payloads).toHaveLength(1)
      expect(result.payloads[0].workspaceId).toBe('free-workspace')
      expect(result.payloads[0]).not.toHaveProperty('owner')
      const [waiting] = await connection`SELECT count(*)::int AS count
        FROM file_search_dispatch_queue WHERE entity_type = 'project' AND entity_id = 'busy-project'`
      expect(waiting.count).toBe(1)
      await holder`COMMIT`
      const resumed = await prepareWorkspaceFileSearchDispatch()
      expect(resumed.payloads).toHaveLength(1)
      expect(resumed.payloads[0].owner).toEqual({ entityType: 'project', entityId: 'busy-project' })
      expect(resumed.payloads[0]).not.toHaveProperty('workspaceId')
    } finally {
      await holder`ROLLBACK`
      holder.release()
    }
  })

  it('separates owner capacity when a workspace and Project use the same identifier', async () => {
    await seedQueue('shared-id', 2, 1)
    await seedQueue('shared-id', 2, 0, 'project')
    const result = await prepareWorkspaceFileSearchDispatch()
    const scopes = result.payloads.map((payload) =>
      'workspaceId' in payload
        ? `legacy:${payload.workspaceId}`
        : `${payload.owner?.entityType}:${payload.owner?.entityId}`
    )
    expect([...scopes].sort()).toEqual([
      'legacy:shared-id',
      'project:shared-id',
      'project:shared-id',
    ])
    const [invalid] =
      await connection`SELECT count(*)::int AS count FROM workspace_file_search_revision
      WHERE entity_type = 'project' AND workspace_id IS NOT NULL`
    expect(invalid.count).toBe(0)
  })

  it('skips a locked candidate without losing it or exceeding workspace capacity', async () => {
    await seedQueue('workspace-1', 3, 1)
    await connection.begin(async (tx) => {
      await tx`SELECT file_id FROM workspace_file_search_revision
        WHERE file_id = 'workspace-1-000001' FOR UPDATE`
      const results = await Promise.all([
        prepareWorkspaceFileSearchDispatch(),
        prepareWorkspaceFileSearchDispatch(),
      ])
      expect(results.flatMap((result) => result.payloads).map((payload) => payload.fileId)).toEqual(
        ['workspace-1-000002']
      )
      const [locked] = await tx`SELECT dispatched_at FROM workspace_file_search_revision
        WHERE file_id = 'workspace-1-000001'`
      expect(locked.dispatched_at).toBeNull()
    })
    expect((await prepareWorkspaceFileSearchDispatch()).payloads).toEqual([])
    await connection`UPDATE workspace_file_search_revision SET status = 'ready'
      WHERE file_id = 'workspace-1-000002'`
    const retry = await prepareWorkspaceFileSearchDispatch()
    expect(retry.payloads.map((payload) => payload.fileId)).toEqual(['workspace-1-000001'])
  })

  it('claims only available slots from a large backlog and preserves current-file eligibility', async () => {
    await seedQueue('workspace-1', 10_000, 1)
    await seedQueue('workspace-2', 3)
    await connection`UPDATE workspace_files SET deleted_at = now() WHERE id = 'workspace-1-000001'`
    await connection`UPDATE workspace_files SET content_updated_at = '2026-09-17'
      WHERE id = 'workspace-1-000002'`
    await connection`UPDATE workspace_files SET context = 'execution' WHERE id = 'workspace-1-000003'`
    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.payloads.map((payload) => payload.fileId).sort()).toEqual([
      'workspace-1-000004',
      'workspace-2-000001',
      'workspace-2-000002',
    ])
    expect((await prepareWorkspaceFileSearchDispatch()).payloads).toEqual([])
  })

  it('honors the remaining global capacity across workspace probes', async () => {
    await seedQueue('workspace-1', 3)
    await seedQueue('workspace-2', 3)
    await seedQueue('workspace-active', 0, 99)
    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.payloads).toHaveLength(1)
    expect((await prepareWorkspaceFileSearchDispatch()).payloads).toEqual([])
    const [row] =
      await connection`SELECT count(*)::int AS active FROM workspace_file_search_revision
      WHERE status = 'pending' AND dispatched_at IS NOT NULL`
    expect(row.active).toBe(100)
  })

  /** Live files with ready revisions: owners a backfill page wakes with nothing to claim. */
  async function seedIndexedOwners(prefix: string, count: number) {
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      SELECT ${prefix} || lpad(n::text, 4, '0') || '-file', ${prefix} || lpad(n::text, 4, '0'),
        'workspace', '2026-09-16'
      FROM generate_series(1, ${count}) n`
    await connection`INSERT INTO workspace_file_search_revision
      (file_id, workspace_id, entity_type, entity_id, source_content_updated_at, status, updated_at)
      SELECT id, workspace_id, 'workspace', workspace_id, content_updated_at, 'ready', '2026-09-16'
      FROM workspace_files WHERE id LIKE ${`${prefix}%`}`
  }

  /**
   * Writes a file through the real `workspace_file_search_mark_pending` trigger, attached only for
   * this insert so the other fixtures keep seeding revisions and queue rows directly.
   */
  async function writeFile(workspaceId: string) {
    await connection.begin(async (tx) => {
      await tx`CREATE TRIGGER write_marks_pending
        AFTER INSERT OR UPDATE OF content_updated_at, deleted_at, context, workspace_id
        ON workspace_files FOR EACH ROW EXECUTE FUNCTION workspace_file_search_mark_pending()`
      await tx`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
        VALUES (${`${workspaceId}-written`}, ${workspaceId}, 'workspace', '2026-09-16')`
      await tx`DROP TRIGGER write_marks_pending ON workspace_files`
    })
  }

  /**
   * Fills global capacity with claims of an owner that is neither queued nor walked by the
   * backfill (its files are deleted), leaving `slots` free.
   */
  async function leaveSlots(slots: number) {
    await seedQueue('workspace-active', 0, FILE_SEARCH_INDEX_MAX_OUTSTANDING - slots)
    await connection`DELETE FROM file_search_dispatch_queue WHERE entity_id = 'workspace-active'`
    await connection`UPDATE workspace_files SET deleted_at = now() WHERE workspace_id = 'workspace-active'`
  }

  const wakeUps = FILE_SEARCH_INDEX_DISPATCH_WORKSPACES * 2 + 50
  it.each([
    ['an owner the page did not reach', 'written-workspace', 0],
    ['an owner the page left queued', `reconciled-${String(wakeUps).padStart(4, '0')}`, 1],
  ])(
    'serves a file write to %s ahead of a backfill page of reconciliation wake-ups',
    async (_, owner, queuedRows) => {
      await seedIndexedOwners('reconciled-', wakeUps)
      const first = await prepareWorkspaceFileSearchDispatch()
      expect(first.backfilledFiles).toBe(wakeUps)
      expect(first.payloads).toEqual([])
      // A queued owner's write takes the conflict path; an unqueued owner's takes the insert path.
      const [queued] = await connection`SELECT count(*)::int AS count
      FROM file_search_dispatch_queue WHERE entity_id = ${owner}`
      expect(queued.count).toBe(queuedRows)

      await writeFile(owner)
      const next = await prepareWorkspaceFileSearchDispatch()
      expect(next.payloads.map((payload) => payload.fileId)).toEqual([`${owner}-written`])
    }
  )

  it('keeps a queued reconciliation wake-up behind woken work when the backfill passes it again', async () => {
    await leaveSlots(1)
    // Queued by an earlier page, with nothing to claim; its stamp is older than the woken owner's.
    await seedIndexedOwners('reconciled-', 1)
    await connection`INSERT INTO file_search_dispatch_queue
      (entity_type, entity_id, enqueued_at, updated_at, last_dispatched_at)
      VALUES ('workspace', 'reconciled-0001', now() - interval '2 hours',
        now() - interval '2 hours', now() - interval '2 hours')`
    await seedQueue('woken-workspace', 1)
    await connection`UPDATE file_search_dispatch_queue
      SET last_dispatched_at = now() - interval '1 hour' WHERE entity_id = 'woken-workspace'`
    await connection`UPDATE workspace_file_search_backfill SET completed_at = NULL`

    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.backfilledFiles).toBeGreaterThan(0)
    expect(result.payloads.map((payload) => payload.fileId)).toEqual(['woken-workspace-000001'])
  })

  it('rotates a woken owner whose slots are full behind an older waiting owner', async () => {
    await leaveSlots(1 + FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING)
    // Both of its slots are taken and it has more files; a write woke it after its last dispatch.
    await seedQueue('busy-workspace', 3, FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING)
    await connection`UPDATE file_search_dispatch_queue
      SET last_dispatched_at = now() - interval '10 minutes' WHERE entity_id = 'busy-workspace'`
    await seedQueue('waiting-workspace', 1)
    await connection`UPDATE file_search_dispatch_queue SET last_dispatched_at = now() - interval '1 hour',
      updated_at = now() - interval '1 hour' WHERE entity_id = 'waiting-workspace'`

    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.payloads.map((payload) => payload.fileId)).toEqual(['waiting-workspace-000001'])
  })

  it('fills the free capacity in selection order, so a woken owner is not outbid by an older backlog', async () => {
    await leaveSlots(2)
    // Served ten minutes ago and not woken since, with older pending files than the fresh write.
    await seedQueue('backlog-workspace', 3)
    await connection`UPDATE file_search_dispatch_queue SET last_dispatched_at = now() - interval '10 minutes',
      updated_at = now() - interval '10 minutes' WHERE entity_id = 'backlog-workspace'`
    await writeFile('fresh-workspace')

    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.payloads.map((payload) => payload.fileId).sort()).toEqual([
      'backlog-workspace-000001',
      'fresh-workspace-written',
    ])
  })

  it('keeps a reaped claim woken when the backfill queues its owner in the same pass', async () => {
    await leaveSlots(1)
    // Its only claim was abandoned before its run was enqueued; nothing has queued its owner yet.
    await seedQueue('reaped-workspace', 0, 1)
    await connection`DELETE FROM file_search_dispatch_queue WHERE entity_id = 'reaped-workspace'`
    await connection`UPDATE workspace_file_search_revision
      SET handoff_expires_at = clock_timestamp() - interval '1 millisecond'
      WHERE file_id = 'reaped-workspace-000001'`
    // Served an hour ago and not woken since: it wins the single slot only if the reap is lost.
    await seedQueue('waiting-workspace', 1)
    await connection`UPDATE file_search_dispatch_queue SET last_dispatched_at = now() - interval '1 hour',
      updated_at = now() - interval '1 hour' WHERE entity_id = 'waiting-workspace'`
    await connection`UPDATE workspace_file_search_backfill SET completed_at = NULL`

    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.reapedClaims).toBe(1)
    expect(result.payloads.map((payload) => payload.fileId)).toEqual(['reaped-workspace-000001'])
  })

  it('serves a fresh write before work the backfill found, then the backfill work', async () => {
    await leaveSlots(0)
    await connection`UPDATE workspace_file_search_backfill SET completed_at = NULL`
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      VALUES ('backfill-found-file', 'backfill-found', 'workspace', '2026-09-16')`
    // No capacity: the page seeds and queues the unindexed file's owner but claims nothing.
    const seeded = await prepareWorkspaceFileSearchDispatch()
    expect(seeded.backfilledFiles).toBeGreaterThan(0)
    expect(seeded.payloads).toEqual([])

    await writeFile('fresh-write')
    const served: string[] = []
    for (let pass = 0; pass < 2; pass++) {
      // Free exactly one slot, so each pass claims for one owner.
      await connection`UPDATE workspace_file_search_revision SET status = 'ready'
        WHERE file_id = (SELECT file_id FROM workspace_file_search_revision
          WHERE status = 'pending' AND dispatched_at IS NOT NULL ORDER BY file_id LIMIT 1)`
      const result = await prepareWorkspaceFileSearchDispatch()
      served.push(...result.payloads.map((payload) => payload.fileId))
    }
    expect(served).toEqual(['fresh-write-written', 'backfill-found-file'])
  })

  it('leaves an owner queued by a file write at the front when a backfill page passes it', async () => {
    await leaveSlots(1)
    // Woken and served an hour ago: it wins the single slot only if the write is demoted.
    await seedQueue('earlier-served', 1)
    await connection`UPDATE file_search_dispatch_queue
      SET last_dispatched_at = now() - interval '1 hour' WHERE entity_id = 'earlier-served'`
    await writeFile('written-workspace')
    await connection`UPDATE workspace_file_search_backfill SET completed_at = NULL`

    const result = await prepareWorkspaceFileSearchDispatch()
    expect(result.backfilledFiles).toBeGreaterThan(0)
    expect(result.payloads.map((payload) => payload.fileId)).toEqual(['written-workspace-written'])
  })

  it('walks every live workspace file exactly once across backfill pages', async () => {
    /** Deliberately not a whole number of pages, so the short final page ends the walk. */
    const files =
      2 * FILE_SEARCH_BACKFILL_PAGE_SIZE + Math.floor(FILE_SEARCH_BACKFILL_PAGE_SIZE / 2)
    const expectedPages = Math.ceil(files / FILE_SEARCH_BACKFILL_PAGE_SIZE)
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      SELECT md5(n::text), 'workspace-' || lpad((n % 7)::text, 2, '0'), 'workspace', '2026-09-16'
      FROM generate_series(1, ${files}) n`
    await connection`INSERT INTO workspace_files
      (id, workspace_id, context, deleted_at, content_updated_at)
      VALUES ('skipped-deleted', 'workspace-00', 'workspace', now(), '2026-09-16')`
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      VALUES ('skipped-context', 'workspace-00', 'execution', '2026-09-16')`

    let pages = 0
    let completed = false
    while (!completed) {
      await prepareWorkspaceFileSearchDispatch()
      pages += 1
      const [cursor] = await connection`SELECT completed_at FROM workspace_file_search_backfill`
      completed = cursor.completed_at !== null
      expect(pages).toBeLessThanOrEqual(expectedPages)
    }

    expect(pages).toBe(expectedPages)
    const [seeded] =
      await connection`SELECT count(*)::int AS total FROM workspace_file_search_revision`
    expect(seeded.total).toBe(files)
    const [skipped] = await connection`SELECT count(*)::int AS missed FROM workspace_files file
      WHERE file.context = 'workspace' AND file.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM workspace_file_search_revision revision
          WHERE revision.file_id = file.id)`
    expect(skipped.missed).toBe(0)
  }, 30_000)

  it('seeds only files missing a revision and locks no file it already indexes', async () => {
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      SELECT 'file-' || lpad(n::text, 4, '0'), 'workspace-1', 'workspace',
        CASE WHEN n = 31 THEN timestamp '2026-09-17' ELSE timestamp '2026-09-16' END
      FROM generate_series(1, 50) n`
    /** The owner trigger locks each file it checks, so the fixture's own revisions bypass it. */
    await connection.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`
      await tx`INSERT INTO workspace_file_search_revision
        (file_id, workspace_id, entity_type, entity_id, source_content_updated_at, status)
        SELECT id, workspace_id, 'workspace', workspace_id, content_updated_at, 'ready'
        FROM workspace_files WHERE id NOT IN ('file-0007', 'file-0031')`
    })

    await prepareWorkspaceFileSearchDispatch()

    const seeded = await connection`SELECT file_id, source_content_updated_at::date::text AS source
      FROM workspace_file_search_revision WHERE status = 'pending' ORDER BY file_id`
    expect(seeded.map((row) => [row.file_id, row.source])).toEqual([
      ['file-0007', '2026-09-16'],
      ['file-0031', '2026-09-17'],
    ])
    const locked = await connection`SELECT id FROM workspace_files WHERE xmax <> 0 ORDER BY id`
    expect(locked.map((row) => row.id)).toEqual(['file-0007', 'file-0031'])
  })

  it('seeks the keyset index for the backfill cursor rather than filtering', async () => {
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      SELECT md5(n::text), 'workspace-' || lpad((n % 7)::text, 2, '0'), 'workspace', '2026-09-16'
      FROM generate_series(1, ${2 * FILE_SEARCH_BACKFILL_PAGE_SIZE}) n`
    await connection`ANALYZE workspace_files`

    /** The first page leaves a cursor behind; the second is the one that has to seek to it. */
    await prepareWorkspaceFileSearchDispatch()
    statements.length = 0
    await prepareWorkspaceFileSearchDispatch()

    const walk = statements.find(
      (statement) =>
        statement.query.includes('from "workspace_files"') &&
        statement.query.includes('order by CASE WHEN')
    )
    expect(walk).toBeDefined()
    expect(walk?.query).toContain(
      'coalesce("workspace_files"."project_id", "workspace_files"."workspace_id"), "workspace_files"."id") >'
    )

    const plan = await connection.begin(async (tx) => {
      /**
       * At fixture scale a sequential scan is genuinely cheapest, so the planner is pinned to the
       * choice production makes on a table where it is not. What is asserted is the shape the
       * planner can still only reach from a row-wise cursor: the `OR` spelling stays a filter under
       * these same settings, which is the regression this guards.
       */
      await tx`SET LOCAL enable_seqscan = off`
      await tx`SET LOCAL enable_sort = off`
      const rows = await tx.unsafe(`EXPLAIN ${walk?.query}`, walk?.params as never[])
      return rows.map((row: Record<string, unknown>) => row['QUERY PLAN']).join('\n')
    })

    expect(plan).toMatch(/Index Only Scan using workspace_files_search_owner_cover_idx/)
    expect(plan).toMatch(/Index Cond:.*ROW\(/)
  }, 30_000)

  it('probes each walked file for its revision rather than scanning every revision', async () => {
    const files = 20 * FILE_SEARCH_BACKFILL_PAGE_SIZE
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      SELECT md5(n::text), 'workspace-' || lpad((n % 7)::text, 2, '0'), 'workspace', '2026-09-16'
      FROM generate_series(1, ${files}) n`
    await connection.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`
      await tx`INSERT INTO workspace_file_search_revision
        (file_id, workspace_id, entity_type, entity_id, source_content_updated_at, status)
        SELECT id, workspace_id, 'workspace', workspace_id, content_updated_at, 'ready'
        FROM workspace_files`
    })
    await connection`VACUUM (ANALYZE) workspace_files, workspace_file_search_revision`

    await prepareWorkspaceFileSearchDispatch()
    statements.length = 0
    await prepareWorkspaceFileSearchDispatch()

    const walk = statements.find(
      (statement) =>
        statement.query.includes('from "workspace_files"') &&
        statement.query.includes('order by CASE WHEN')
    )
    expect(walk).toBeDefined()
    const [explained] = await connection.unsafe(
      `EXPLAIN (FORMAT JSON) ${walk?.query}`,
      walk?.params as never[]
    )
    const nodes = planNodes((explained['QUERY PLAN'] as { Plan: QueryPlan }[])[0].Plan)

    /**
     * A page reads a thousand files, but a revision check the planner sizes against every file
     * left in the walk hashes the whole revision table on each page instead of probing it once
     * per file returned.
     */
    expect(
      nodes
        .filter((node) => node['Relation Name'] === 'workspace_file_search_revision')
        .map((node) => ({ index: node['Index Name'], condition: node['Index Cond'] }))
    ).toEqual([
      { index: 'workspace_file_search_revision_pkey', condition: '(file_id = workspace_files.id)' },
    ])
  }, 30_000)

  it('claims from the ordered pending index rather than a hash join over the backlog', async () => {
    await seedQueue('workspace-1', 10_000)
    await connection`ANALYZE workspace_files`
    await connection`ANALYZE workspace_file_search_revision`

    statements.length = 0
    await prepareWorkspaceFileSearchDispatch()

    const claim = statements.find((statement) =>
      statement.query.includes('FOR UPDATE OF search_index SKIP LOCKED')
    )
    expect(claim).toBeDefined()

    const plan = await connection.begin(async (tx) => {
      /**
       * At fixture scale the planner already nests the join, so it is pinned to the choice
       * production makes when it misestimates the timestamp equi-join under `FOR UPDATE`. A join
       * spelling then hashes every file and every pending revision of the workspace and sorts the
       * whole backlog before the top-N cut; the correlated LATERAL cannot be flattened into that
       * join, so the claim stays an ordered walk of the pending index.
       */
      await tx`SET LOCAL enable_nestloop = off`
      const rows = await tx.unsafe(`EXPLAIN ${claim?.query}`, claim?.params as never[])
      return rows.map((row: Record<string, unknown>) => row['QUERY PLAN']).join('\n')
    })

    /** The locked candidate scan must be fed by the ordered index walk, not a sorted hash join. */
    expect(plan).toMatch(
      /LockRows[^\n]*\n\s*-> {2}Nested Loop[^\n]*\n\s*-> {2}Index Scan using file_search_revision_owner_pending_idx/
    )
    expect(plan).not.toMatch(/Sort Key: search_index(_\d+)?\.updated_at/)
  }, 30_000)
})
