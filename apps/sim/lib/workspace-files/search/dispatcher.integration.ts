/** Real PostgreSQL cancellation must roll back preparation and release its advisory lock. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { withUtcTimestamps } from '@sim/db/timestamps'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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

import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import {
  FILE_SEARCH_BACKFILL_PAGE_SIZE,
  FILE_SEARCH_DISPATCH_HANDOFF_MS,
  FILE_SEARCH_INDEX_DISPATCH_WORKSPACES,
  FILE_SEARCH_INDEX_MAX_OUTSTANDING,
  FILE_SEARCH_INDEX_STALE_DISPATCH_MS,
  FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING,
  FILE_SEARCH_RECONCILE_INTERVAL_MS,
} from '@/lib/workspace-files/search/constants'
import {
  dispatchWorkspaceFileSearchIndexJobs,
  hasWorkspaceFileSearchDispatchWork,
  prepareWorkspaceFileSearchDispatch,
} from '@/lib/workspace-files/search/dispatcher'

interface QueryPlan {
  'Node Type': string
  'Relation Name'?: string
  'Index Name'?: string
  'Index Cond'?: string
  'Shared Hit Blocks': number
  'Shared Read Blocks': number
  Plans?: QueryPlan[]
}

function planNodes(plan: QueryPlan): QueryPlan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)]
}

describe('workspace file search dispatch PostgreSQL deadlines', () => {
  const schemaName = `dispatch_test_${generateId().replaceAll('-', '')}`
  const databaseUrl = readTestDatabaseUrl()
  /** Every statement the dispatcher issues, so a test can EXPLAIN the exact SQL it ran. */
  const statements: { query: string; params: readonly unknown[] }[] = []
  const connection = postgres(
    databaseUrl,
    withUtcTimestamps({
      max: 3,
      prepare: false,
      fetch_types: false,
      connection: { search_path: `${schemaName},public` },
      onnotice: () => {},
      debug: (_connection: unknown, query: string, params: readonly unknown[]) => {
        statements.push({ query, params })
      },
    })
  )
  const readMigration = (file: string) =>
    readFileSync(resolve(process.cwd(), '../../packages/db/migrations', file), 'utf8')
  /** 0468 redefines the file trigger without the retired workspace-queue enqueue. */
  const currentMarkPending = readMigration('0468_retire_legacy_search_and_contracts.sql')
    .split('--> statement-breakpoint')
    .find((statement) =>
      statement.includes('CREATE OR REPLACE FUNCTION workspace_file_search_mark_pending()')
    )
  if (!currentMarkPending)
    throw new Error('0468 no longer defines workspace_file_search_mark_pending')
  const migration = [
    readMigration('0426_file_search_owner_scope.sql'),
    readMigration('0428_file_search_dependency_owner.sql'),
    currentMarkPending,
  ]
    .join('\n--> statement-breakpoint\n')
    .replaceAll('"public".', `"${schemaName}".`)
  const ownerIndexes = [
    ['file_search_chunk_owner_content_idx', 'workspace_file_search_chunk'],
    ['file_search_revision_owner_pending_idx', 'workspace_file_search_revision'],
    ['file_search_revision_owner_status_idx', 'workspace_file_search_revision'],
    ['workspace_files_search_owner_keyset_idx', 'workspace_files'],
  ] as const

  async function migrateOwnerSearch() {
    const session = await connection.reserve()
    try {
      await session`BEGIN`
      for (const statement of migration.split('--> statement-breakpoint'))
        if (statement.trim()) await session.unsafe(statement)
      await session`COMMIT`
    } finally {
      await session`ROLLBACK`
      await session`RESET lock_timeout`
      session.release()
    }
  }

  async function readOwnerIndexes() {
    return connection`SELECT c.relname, i.indisvalid, i.indisready,
      pg_get_indexdef(i.indexrelid) AS definition, i.indexrelid::int AS oid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND c.relname IN ${connection(ownerIndexes.map(([name]) => name))}
      ORDER BY c.relname`
  }

  beforeAll(async () => {
    await connection`CREATE SCHEMA ${connection(schemaName)}`
    await connection`CREATE TABLE workspace_file_search_backfill (
      id text PRIMARY KEY, after_workspace_id text, after_file_id text,
      completed_at timestamp, updated_at timestamp NOT NULL
    )`
    /**
     * `workspace_id` is nullable here because it is nullable in production. Declaring it NOT NULL
     * lets PostgreSQL discard the walk's `workspace_id IS NOT NULL` clause as trivially true, after
     * which it can no longer prove the partial keyset index covers the query and silently stops
     * using it.
     */
    await connection`CREATE TABLE workspace_files (
      id text PRIMARY KEY, workspace_id text, context text NOT NULL,
      deleted_at timestamp, content_updated_at timestamp NOT NULL,
      project_id text, organization_id text, chat_id text, key text NOT NULL DEFAULT 'key'
    )`
    await connection`CREATE TABLE workflow_test (body_file_id text, workspace_id text, deleted_at timestamp)`
    await connection`CREATE TABLE changelog_release (body_file_id text, workspace_id text)`
    await connection`CREATE TABLE workspace_file_search_revision (
      file_id text PRIMARY KEY, workspace_id text NOT NULL,
      source_content_updated_at timestamp NOT NULL, status text NOT NULL DEFAULT 'pending',
      build_id text, failure_reason text, line_count integer NOT NULL DEFAULT 0,
      indexed_bytes integer NOT NULL DEFAULT 0, chunk_count integer NOT NULL DEFAULT 0,
      dispatched_at timestamp, handoff_expires_at timestamp,
      build_started_at timestamp, abandoned_builds integer NOT NULL DEFAULT 0,
      last_build_artifact_key text,
      updated_at timestamp NOT NULL DEFAULT now()
    )`
    await connection`CREATE INDEX workspace_files_workspace_active_keyset_idx
      ON workspace_files (workspace_id, id)
      WHERE deleted_at IS NULL AND context = 'workspace' AND workspace_id IS NOT NULL`
    await connection`CREATE INDEX workspace_file_search_revision_pending_idx
      ON workspace_file_search_revision
      (workspace_id, updated_at, file_id, source_content_updated_at)
      WHERE status = 'pending' AND dispatched_at IS NULL`
    await connection`CREATE INDEX workspace_file_search_revision_build_idx
      ON workspace_file_search_revision (build_id)`
    await connection`CREATE INDEX workspace_file_search_revision_active_idx
      ON workspace_file_search_revision (dispatched_at, workspace_id)
      WHERE status = 'pending' AND dispatched_at IS NOT NULL`
    await connection`INSERT INTO workspace_file_search_backfill (id, updated_at)
      VALUES ('file-search-owners-v3', '2026-09-16 00:00:00')`
    await connection`CREATE TABLE workspace_file_search_build (id text PRIMARY KEY, workspace_id text NOT NULL, file_id text NOT NULL, expires_at timestamp)`
    await connection`CREATE TABLE workspace_file_search_chunk (build_id text NOT NULL, workspace_id text NOT NULL, content text NOT NULL, ordinal integer NOT NULL, PRIMARY KEY(build_id, ordinal))`
    await connection`CREATE INDEX workspace_file_search_build_cleanup_idx
      ON workspace_file_search_build (expires_at, id) WHERE expires_at IS NOT NULL`
    await migrateOwnerSearch()
    database.current = drizzle(connection)
  })

  beforeEach(async () => {
    mocks.batchTrigger.mockReset()
    await connection`DROP TRIGGER IF EXISTS slow_backfill ON workspace_file_search_backfill`
    await connection`TRUNCATE workspace_files, workspace_file_search_revision, file_search_dispatch_queue, workspace_file_search_build, workspace_file_search_chunk CASCADE`
    await connection`INSERT INTO workspace_file_search_backfill (id, updated_at)
      VALUES ('file-search-owners-v3', '2026-09-16 00:00:00')
      ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, completed_at = NULL,
        after_workspace_id = NULL, after_entity_type = NULL, after_entity_id = NULL, after_file_id = NULL`
  })

  afterAll(async () => {
    try {
      await connection`DROP SCHEMA ${connection(schemaName)} CASCADE`
    } finally {
      await connection.end()
      database.current = undefined
    }
  })

  async function expectAdvisoryLockReleased() {
    await connection.begin(async (tx) => {
      const [row] = await tx`SELECT pg_try_advisory_xact_lock(
        hashtextextended('workspace-file-search-dispatch', 0)
      ) AS acquired`
      expect(row.acquired).toBe(true)
    })
  }

  async function seedQueue(
    workspaceId: string,
    queued: number,
    active = 0,
    entityType: 'workspace' | 'project' = 'workspace'
  ) {
    await connection`UPDATE workspace_file_search_backfill SET completed_at = now()`
    await connection`INSERT INTO workspace_files (id, workspace_id, context, project_id, content_updated_at)
      SELECT ${entityType === 'workspace' ? '' : 'project-'} || ${workspaceId} || '-' || lpad(n::text, 6, '0'),
        ${entityType === 'workspace' ? workspaceId : null}, ${entityType}, ${entityType === 'project' ? workspaceId : null}, '2026-09-16'
      FROM generate_series(1, ${queued + active}) n`
    await connection`INSERT INTO workspace_file_search_revision
      (file_id, workspace_id, entity_type, entity_id, source_content_updated_at, status, updated_at, dispatched_at)
      SELECT id, workspace_id, context, coalesce(project_id, workspace_id), content_updated_at, 'pending', '2026-09-16',
        CASE WHEN row_number() OVER (ORDER BY id DESC) <= ${active} THEN now() ELSE NULL END
      FROM workspace_files WHERE context = ${entityType} AND coalesce(project_id, workspace_id) = ${workspaceId}`
    await connection`INSERT INTO file_search_dispatch_queue
      (entity_type, entity_id, enqueued_at, updated_at) VALUES (${entityType}, ${workspaceId}, now(), now())`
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

      for (const [name, table] of ownerIndexes) {
        await connection`DROP INDEX CONCURRENTLY ${connection(name)}`
        await expect(
          connection`CREATE UNIQUE INDEX CONCURRENTLY ${connection(name)} ON ${connection(table)} ((1))`
        ).rejects.toMatchObject({ code: '23505' })
        if (location === 'recovery')
          await connection`ALTER INDEX ${connection(name)} RENAME TO ${connection(`${name}_failed_0403`)}`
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

    expect(plan).toContain('workspace_files_search_owner_keyset_idx')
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

  it('reconciles a stale compiled document without walking the ready files of its owner', async () => {
    await connection`UPDATE workspace_file_search_backfill SET completed_at = now()`
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      SELECT 'ready-' || lpad(n::text, 6, '0'), 'workspace-1', 'workspace', '2026-09-16'::timestamp
      FROM generate_series(1, 20000) n
      UNION ALL SELECT 'input-file', 'workspace-1', 'workspace', '2026-09-16'`
    await connection`INSERT INTO workspace_file_search_build (id, workspace_id, file_id)
      SELECT 'build-' || id, workspace_id, id FROM workspace_files WHERE id LIKE 'ready-%'`
    await connection`INSERT INTO workspace_file_search_revision
      (file_id, workspace_id, source_content_updated_at, status, build_id)
      SELECT id, workspace_id, content_updated_at, 'ready', 'build-' || id
      FROM workspace_files WHERE id LIKE 'ready-%'`
    /** Written the way the deployed app writes it, without the owner columns. */
    await connection`INSERT INTO file_search_dependency (build_id, file_id, key, source_content_updated_at)
      VALUES ('build-ready-000001', 'input-file', 'replaced-key', '2026-09-16')`
    await connection`INSERT INTO file_search_dispatch_queue (entity_type, entity_id, enqueued_at, updated_at)
      VALUES ('workspace', 'workspace-1', now(), now())`
    await connection`VACUUM (ANALYZE) workspace_files, workspace_file_search_revision, workspace_file_search_build, file_search_dependency`
    const [dependency] = await connection`SELECT entity_type, entity_id FROM file_search_dependency`
    expect(dependency).toEqual({ entity_type: 'workspace', entity_id: 'workspace-1' })

    statements.length = 0
    const dispatch = await prepareWorkspaceFileSearchDispatch()

    expect(dispatch.payloads.map((payload) => payload.fileId)).toEqual(['ready-000001'])
    const [revision] = await connection`SELECT status, build_id FROM workspace_file_search_revision
      WHERE file_id = 'ready-000001'`
    expect(revision).toEqual({ status: 'pending', build_id: null })
    const [build] = await connection`SELECT expires_at FROM workspace_file_search_build
      WHERE id = 'build-ready-000001'`
    expect(build.expires_at).not.toBeNull()
    expect(await connection`SELECT 1 FROM file_search_dispatch_queue`).toHaveLength(0)

    const reconcile = statements.find(
      (statement) =>
        statement.query.startsWith('select') && statement.query.includes('file_search_dependency')
    )
    const dequeue = statements.find((statement) =>
      statement.query.startsWith('delete from "file_search_dispatch_queue"')
    )
    expect(reconcile).toBeDefined()
    expect(dequeue).toBeDefined()
    await connection`INSERT INTO file_search_dispatch_queue (entity_type, entity_id, enqueued_at, updated_at)
      VALUES ('workspace', 'workspace-1', now(), now())`
    const session = await connection.reserve()
    try {
      for (const statement of [reconcile, dequeue]) {
        await session`BEGIN`
        const [explained] = await session.unsafe(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement?.query}`,
          statement?.params as never[]
        )
        await session`ROLLBACK`
        const plan = (explained['QUERY PLAN'] as { Plan: QueryPlan }[])[0].Plan
        /** Buffer work, unlike wall-clock time, catches a walk of the owner's ready revisions. */
        expect(plan['Shared Hit Blocks'] + plan['Shared Read Blocks']).toBeLessThan(100)
      }
    } finally {
      await session`ROLLBACK`
      session.release()
    }
  }, 60_000)

  it('releases a claim abandoned before its enqueue once its handoff expires', async () => {
    await seedQueue('workspace-1', 3)
    /** Preparing without enqueueing is a dispatcher stopped between its commit and its enqueue. */
    const abandoned = await prepareWorkspaceFileSearchDispatch()
    expect(abandoned.payloads).toHaveLength(2)
    const deadlines = await connection`SELECT
      extract(epoch FROM handoff_expires_at - clock_timestamp()) * 1000 AS remaining_ms
      FROM workspace_file_search_revision WHERE dispatched_at IS NOT NULL`
    expect(deadlines).toHaveLength(2)
    for (const { remaining_ms } of deadlines) {
      expect(Number(remaining_ms)).toBeGreaterThan(FILE_SEARCH_DISPATCH_HANDOFF_MS - 10_000)
      expect(Number(remaining_ms)).toBeLessThanOrEqual(FILE_SEARCH_DISPATCH_HANDOFF_MS)
    }
    /** Until the deadline passes, the claims keep holding their workspace's slots. */
    expect(await prepareWorkspaceFileSearchDispatch()).toMatchObject({
      payloads: [],
      reapedClaims: 0,
      abandonedClaims: 0,
    })

    await connection`UPDATE workspace_file_search_revision
      SET handoff_expires_at = clock_timestamp() - interval '1 millisecond'
      WHERE dispatched_at IS NOT NULL`
    const recovered = await prepareWorkspaceFileSearchDispatch()
    expect(recovered.reapedClaims).toBe(2)
    expect(recovered.abandonedClaims).toBe(2)
    expect(recovered.payloads).toHaveLength(2)
    const abandonedToken = abandoned.payloads[0].dispatchToken
    if (!abandonedToken) throw new Error('Every claim carries its dispatch token')
    expect(recovered.payloads.map((payload) => payload.dispatchToken)).not.toContain(abandonedToken)
    const [left] = await connection`SELECT count(*)::int AS claims
      FROM workspace_file_search_revision WHERE dispatched_at = ${abandonedToken}::timestamp`
    expect(left.claims).toBe(0)
    const [unclaimed] = await connection`SELECT count(*)::int AS deadlines
      FROM workspace_file_search_revision
      WHERE dispatched_at IS NULL AND handoff_expires_at IS NOT NULL`
    expect(unclaimed.deadlines).toBe(0)
  })

  it('leaves an enqueued claim to its run until the stale-dispatch window', async () => {
    await seedQueue('workspace-1', 1)
    /** A millisecond revision, as file writes store, so the handoff must match it exactly. */
    await connection`UPDATE workspace_files SET content_updated_at = '2026-09-16 12:34:56.789'`
    await connection`UPDATE workspace_file_search_revision
      SET source_content_updated_at = '2026-09-16 12:34:56.789'`
    mocks.batchTrigger.mockResolvedValueOnce({ batchId: 'batch-1' })
    await expect(dispatchWorkspaceFileSearchIndexJobs()).resolves.toMatchObject({
      dispatchedFiles: 1,
    })
    const [claim] = await connection`SELECT handoff_expires_at FROM workspace_file_search_revision
      WHERE dispatched_at IS NOT NULL`
    expect(claim.handoff_expires_at).toBeNull()

    /** A run can wait in its queue or back off for an hour without being taken for abandoned. */
    await connection`UPDATE workspace_file_search_revision
      SET dispatched_at = dispatched_at - interval '1 hour' WHERE dispatched_at IS NOT NULL`
    expect((await prepareWorkspaceFileSearchDispatch()).reapedClaims).toBe(0)
    await connection`UPDATE workspace_file_search_revision
      SET dispatched_at = dispatched_at - ${FILE_SEARCH_INDEX_STALE_DISPATCH_MS} * interval '1 millisecond'
      WHERE dispatched_at IS NOT NULL`
    expect(await prepareWorkspaceFileSearchDispatch()).toMatchObject({
      reapedClaims: 1,
      abandonedClaims: 0,
    })
  })

  it('does not complete the handoff of a claim released and claimed again meanwhile', async () => {
    await seedQueue('workspace-1', 1)
    mocks.batchTrigger.mockImplementationOnce(async () => {
      /** Another dispatch releases this claim and claims the revision again under its own token. */
      await connection`UPDATE workspace_file_search_revision
        SET dispatched_at = '2099-01-01', handoff_expires_at = '2099-01-01'
        WHERE dispatched_at IS NOT NULL`
      return { batchId: 'batch-1' }
    })

    await dispatchWorkspaceFileSearchIndexJobs()

    const [claim] = await connection`SELECT handoff_expires_at::text AS handoff
      FROM workspace_file_search_revision WHERE dispatched_at IS NOT NULL`
    expect(claim.handoff).toBe('2099-01-01 00:00:00')
  })

  it('records the handoff around a claim another transaction holds instead of waiting', async () => {
    await seedQueue('workspace-1', 2)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let holder: Promise<unknown> | undefined
    mocks.batchTrigger.mockImplementationOnce(async () => {
      /** A run beginning its build holds its claim while the handoff is being recorded. */
      let locked = () => {}
      const lockReady = new Promise<void>((resolve) => {
        locked = resolve
      })
      holder = connection.begin(async (tx) => {
        await tx`SELECT file_id FROM workspace_file_search_revision
          WHERE file_id = 'workspace-1-000001' FOR UPDATE`
        locked()
        await held
      })
      await lockReady
      return { batchId: 'batch-1' }
    })
    try {
      await expect(dispatchWorkspaceFileSearchIndexJobs()).resolves.toMatchObject({
        dispatchedFiles: 2,
      })
      const claims = await connection`SELECT file_id,
        handoff_expires_at IS NOT NULL AS pending_handoff
        FROM workspace_file_search_revision ORDER BY file_id`
      expect([...claims]).toEqual([
        { file_id: 'workspace-1-000001', pending_handoff: true },
        { file_id: 'workspace-1-000002', pending_handoff: false },
      ])
    } finally {
      release()
      await holder
    }
  })

  it('keeps enqueued claims when recording their handoff fails', async () => {
    await seedQueue('workspace-1', 1)
    await connection`CREATE FUNCTION reject_handoff() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'handoff unavailable';
      END
    $$`
    await connection`CREATE TRIGGER reject_handoff BEFORE UPDATE OF handoff_expires_at
      ON workspace_file_search_revision FOR EACH ROW
      WHEN (OLD.handoff_expires_at IS NOT NULL AND NEW.handoff_expires_at IS NULL
        AND NEW.dispatched_at IS NOT NULL)
      EXECUTE FUNCTION reject_handoff()`
    try {
      mocks.batchTrigger.mockResolvedValueOnce({ batchId: 'batch-1' })
      await expect(dispatchWorkspaceFileSearchIndexJobs()).resolves.toMatchObject({
        dispatchedFiles: 1,
      })
      const [claim] = await connection`SELECT dispatched_at, handoff_expires_at
        FROM workspace_file_search_revision`
      expect(claim.dispatched_at).not.toBeNull()
      expect(claim.handoff_expires_at).not.toBeNull()
    } finally {
      await connection`DROP TRIGGER reject_handoff ON workspace_file_search_revision`
      await connection`DROP FUNCTION reject_handoff()`
    }
  })

  it('fails on a locked backfill row and releases the dispatcher lock', async () => {
    let release = () => {}
    let locked = () => {}
    const releaseLock = new Promise<void>((resolve) => {
      release = resolve
    })
    const lockReady = new Promise<void>((resolve) => {
      locked = resolve
    })
    const blocker = connection.begin(async (tx) => {
      await tx`SELECT id FROM workspace_file_search_backfill FOR UPDATE`
      locked()
      await releaseLock
    })
    await lockReady
    try {
      const failure = await prepareWorkspaceFileSearchDispatch().catch((error: unknown) => error)
      expect(getPostgresErrorCode(failure)).toBe('55P03')
      await expectAdvisoryLockReleased()
    } finally {
      release()
      await blocker
    }
  })

  it('cancels a slow statement and rolls back its earlier writes', async () => {
    await connection`CREATE FUNCTION slow_backfill() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE workspace_file_search_backfill SET updated_at = '2099-01-01';
        PERFORM pg_sleep(15);
        RETURN NEW;
      END
    $$`
    await connection`CREATE TRIGGER slow_backfill BEFORE INSERT ON workspace_file_search_backfill
      FOR EACH ROW EXECUTE FUNCTION slow_backfill()`

    const failure = await prepareWorkspaceFileSearchDispatch().catch((error: unknown) => error)

    expect(getPostgresErrorCode(failure)).toBe('57014')
    const [row] =
      await connection`SELECT updated_at::text AS updated_at FROM workspace_file_search_backfill`
    expect(row.updated_at).toBe('2026-09-16 00:00:00')
    await expectAdvisoryLockReleased()
  }, 20_000)

  it('releases committed claims without the preparation deadlines', async () => {
    const fileId = generateId()
    const workspaceId = generateId()
    await connection`UPDATE workspace_file_search_backfill SET completed_at = now()`
    await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
      VALUES (${fileId}, ${workspaceId}, 'workspace', '2026-09-16')`
    await connection`INSERT INTO workspace_file_search_revision
      (file_id, workspace_id, source_content_updated_at, status, updated_at)
      VALUES (${fileId}, ${workspaceId}, '2026-09-16', 'pending', now())`
    await connection`INSERT INTO file_search_dispatch_queue
      (entity_type, entity_id, enqueued_at, updated_at) VALUES ('workspace', ${workspaceId}, now(), now())`
    await connection`CREATE TABLE cleanup_timeouts (
      lock_timeout text, statement_timeout text, transaction_timeout text
    )`
    await connection`CREATE FUNCTION record_cleanup_timeouts() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO cleanup_timeouts VALUES (
          current_setting('lock_timeout'),
          current_setting('statement_timeout'),
          coalesce(current_setting('transaction_timeout', true), current_setting('idle_in_transaction_session_timeout'))
        );
        RETURN NEW;
      END
    $$`
    await connection`CREATE TRIGGER record_cleanup_timeouts AFTER UPDATE OF dispatched_at
      ON workspace_file_search_revision FOR EACH ROW
      WHEN (OLD.dispatched_at IS NOT NULL AND NEW.dispatched_at IS NULL)
      EXECUTE FUNCTION record_cleanup_timeouts()`

    const enqueueError = new Error('Queue unavailable')
    mocks.batchTrigger.mockRejectedValueOnce(enqueueError)

    await expect(dispatchWorkspaceFileSearchIndexJobs()).rejects.toBe(enqueueError)
    expect(mocks.batchTrigger).toHaveBeenCalledWith('workspace-file-search-index', [
      expect.objectContaining({
        payload: {
          dispatchToken: expect.any(String),
          fileId,
          workspaceId,
          sourceContentUpdatedAt: '2026-09-16T00:00:00.000Z',
        },
      }),
    ])
    const [index] =
      await connection`SELECT dispatched_at, handoff_expires_at FROM workspace_file_search_revision
      WHERE file_id = ${fileId}`
    expect(index.dispatched_at).toBeNull()
    expect(index.handoff_expires_at).toBeNull()
    const [queued] = await connection`SELECT entity_id FROM file_search_dispatch_queue
      WHERE entity_type = 'workspace' AND entity_id = ${workspaceId}`
    expect(queued.entity_id).toBe(workspaceId)
    const timeouts = await connection`SELECT * FROM cleanup_timeouts`
    expect([...timeouts]).toEqual([
      { lock_timeout: '0', statement_timeout: '0', transaction_timeout: '0' },
    ])
  })

  describe('dispatch work check', () => {
    const reconcileSeconds = FILE_SEARCH_RECONCILE_INTERVAL_MS / 1000
    const staleSeconds = FILE_SEARCH_INDEX_STALE_DISPATCH_MS / 1000

    /**
     * Everything a deployment between file changes holds: a reconciled backfill, a published
     * revision, a claim whose run is under way, a live build, and a build still inside its lease.
     */
    async function seedIdleDeployment() {
      await connection`UPDATE workspace_file_search_backfill
        SET completed_at = now() - make_interval(secs => ${reconcileSeconds - 60})`
      await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
        VALUES ('ready-file', 'workspace-1', 'workspace', '2026-09-16'),
          ('running-file', 'workspace-1', 'workspace', '2026-09-16')`
      await connection`INSERT INTO workspace_file_search_revision
        (file_id, workspace_id, source_content_updated_at, status, dispatched_at, handoff_expires_at)
        VALUES ('ready-file', 'workspace-1', '2026-09-16', 'ready', NULL, NULL),
          ('running-file', 'workspace-1', '2026-09-16', 'pending',
            now() - make_interval(secs => ${staleSeconds - 60}), clock_timestamp() + interval '1 minute')`
      await connection`INSERT INTO workspace_file_search_build (id, workspace_id, file_id, expires_at)
        VALUES ('published-build', 'workspace-1', 'ready-file', NULL),
          ('leased-build', 'workspace-1', 'running-file', now() + interval '1 minute')`
    }

    it('reports no work for an idle deployment, on which a dispatch pass does nothing', async () => {
      await seedIdleDeployment()

      await expect(hasWorkspaceFileSearchDispatchWork(new Date())).resolves.toBe(false)
      await expect(prepareWorkspaceFileSearchDispatch()).resolves.toMatchObject({
        payloads: [],
        backfilledFiles: 0,
        reapedClaims: 0,
      })
    })

    it.each([
      {
        work: 'a backfill pass that never completed',
        seed: () => connection`UPDATE workspace_file_search_backfill SET completed_at = NULL`,
      },
      {
        work: 'a missing backfill cursor',
        seed: () => connection`DELETE FROM workspace_file_search_backfill`,
      },
      {
        work: 'a backfill reconcile that is due',
        // A minute past the interval, mirroring the not-yet-due case: the check compares a database
        // timestamp with the application clock, so exactly at the boundary it depends on clock skew.
        seed: () => connection`UPDATE workspace_file_search_backfill
          SET completed_at = now() - make_interval(secs => ${reconcileSeconds + 60})`,
      },
      {
        work: 'a queued workspace',
        seed: () => connection`INSERT INTO file_search_dispatch_queue
          (entity_type, entity_id, enqueued_at, updated_at) VALUES ('workspace', 'workspace-1', now(), now())`,
      },
      {
        work: 'a queued Project',
        seed: () => connection`INSERT INTO file_search_dispatch_queue
          (entity_type, entity_id, enqueued_at, updated_at) VALUES ('project', 'project-1', now(), now())`,
      },
      {
        work: 'an expired build',
        seed: () => connection`UPDATE workspace_file_search_build SET expires_at = now()
          WHERE id = 'leased-build'`,
      },
      {
        work: 'a claim past the stale-dispatch window',
        seed: () => connection`UPDATE workspace_file_search_revision
          SET dispatched_at = now() - make_interval(secs => ${staleSeconds + 60})
          WHERE file_id = 'running-file'`,
      },
      {
        work: 'a claim past its handoff deadline',
        seed: () => connection`UPDATE workspace_file_search_revision
          SET handoff_expires_at = clock_timestamp() - interval '1 millisecond'
          WHERE file_id = 'running-file'`,
      },
    ])('reports work for $work', async ({ seed }) => {
      await seedIdleDeployment()
      await seed()

      await expect(hasWorkspaceFileSearchDispatchWork(new Date())).resolves.toBe(true)
    })

    it('probes builds and claims through their indexes beside a large settled backlog', async () => {
      await seedIdleDeployment()
      await connection`INSERT INTO workspace_files (id, workspace_id, context, content_updated_at)
        SELECT 'settled-' || n, 'workspace-' || (n % 50), 'workspace', '2026-09-16'::timestamp
        FROM generate_series(1, 100000) n`
      await connection`INSERT INTO workspace_file_search_revision
        (file_id, workspace_id, source_content_updated_at, status)
        SELECT 'settled-' || n, 'workspace-' || (n % 50), '2026-09-16', 'ready'
        FROM generate_series(1, 100000) n`
      await connection`INSERT INTO workspace_file_search_build (id, workspace_id, file_id, expires_at)
        SELECT 'published-' || n, 'workspace-' || (n % 50), 'settled-' || n, NULL FROM generate_series(1, 100000) n`
      await connection`VACUUM (ANALYZE) workspace_file_search_revision, workspace_file_search_build`
      statements.length = 0
      await expect(hasWorkspaceFileSearchDispatchWork(new Date())).resolves.toBe(false)

      const probe = statements.find((statement) => statement.query.includes('"hasWork"'))
      expect(probe).toBeDefined()
      const [explained] = await connection.unsafe(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${probe?.query}`,
        probe?.params as never[]
      )
      const plan = (explained['QUERY PLAN'] as { Plan: QueryPlan }[])[0].Plan
      const nodes = planNodes(plan)
      const indexes = nodes.map((node) => node['Index Name'])

      expect(indexes).toContain('workspace_file_search_build_cleanup_idx')
      expect(indexes).toContain('workspace_file_search_revision_active_idx')
      expect(
        nodes.filter(
          (node) =>
            node['Node Type'] === 'Seq Scan' &&
            node['Relation Name'] !== 'file_search_dispatch_queue'
        )
      ).toEqual([])
      /** Buffer work, unlike wall-clock time, catches a backlog scan even on a warm local database. */
      expect(plan['Shared Hit Blocks'] + plan['Shared Read Blocks']).toBeLessThan(100)
    }, 60_000)
  })
})
