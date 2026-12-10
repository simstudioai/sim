/** Real PostgreSQL cancellation must roll back preparation and release its advisory lock. */
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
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
  FILE_SEARCH_DISPATCH_HANDOFF_MS,
  FILE_SEARCH_INDEX_STALE_DISPATCH_MS,
  FILE_SEARCH_RECONCILE_INTERVAL_MS,
} from '@/lib/workspace-files/search/constants'
import {
  dispatchWorkspaceFileSearchIndexJobs,
  hasWorkspaceFileSearchDispatchWork,
  prepareWorkspaceFileSearchDispatch,
} from '@/lib/workspace-files/search/dispatcher'
import {
  connection,
  planNodes,
  type QueryPlan,
  seedQueue,
  statements,
  useDispatchSchema,
} from '@/lib/workspace-files/search/dispatcher.test-helpers'

describe('workspace file search dispatch PostgreSQL deadlines', () => {
  useDispatchSchema(database, mocks)

  async function expectAdvisoryLockReleased() {
    await connection.begin(async (tx) => {
      const [row] = await tx`SELECT pg_try_advisory_xact_lock(
        hashtextextended('workspace-file-search-dispatch', 0)
      ) AS acquired`
      expect(row.acquired).toBe(true)
    })
  }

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
