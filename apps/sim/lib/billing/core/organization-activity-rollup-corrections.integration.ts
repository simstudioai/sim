import * as schema from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import {
  blockedAttempts,
  connection,
  database,
  DAY,
  expectEquivalent,
  gateHour,
  HOUR,
  insertLogs,
  legacySummary,
  longWindow,
  NOW,
  NOW_HOUR,
  oneLog,
  registerRollupFixture,
  reopenLastSettledHour,
  runPass,
  SCANNABLE_END,
  scopeOf,
  servedSummary,
  stamp,
  ungateHour,
} from '@/lib/billing/core/organization-activity-rollup.test-helpers'

const holder = vi.hoisted((): { database: object } => ({ database: {} }))

/** Every pool of the app is this test's connection, scoped to its own schema. */
vi.mock('@sim/db', () => {
  const pool = new Proxy(
    {},
    {
      get: (_target, key) => {
        const value = Reflect.get(holder.database, key)
        return typeof value === 'function' ? value.bind(holder.database) : value
      },
    }
  )
  return {
    db: pool,
    dbReplica: pool,
    dbFor: () => pool,
    runOutsideTransactionContext: <T>(work: () => T) => work(),
  }
})
vi.mock('@/lib/core/config/redis', () => ({
  getRedisClient: () => {
    throw new Error('Redis is not used by this suite; the usage cache reads the ledger')
  },
}))
/**
 * The legacy oracle is the uncached SQL (a cached settled day would hide the changes the
 * failure-mode cases make), so every segment misses and the window is read in one range, exactly
 * as a cold cache reads it. The rollup's chat days go through the same cold path.
 */
vi.mock('@/lib/billing/core/usage-segment-cache', () => ({
  readThroughSegments: async <T>({
    segments,
    fetchRange,
  }: {
    segments: { from: Date; to: Date }[]
    fetchRange: (from: Date, to: Date) => Promise<Map<string, T>>
  }): Promise<[string, T][]> => {
    const first = segments[0]
    const last = segments[segments.length - 1]
    if (!first || !last) return []
    const hours = await fetchRange(first.from, last.to)
    return [...hours].map(([hour, value]) => [hour.slice(0, 10), value])
  },
}))

import { markFinishedRunsDirty } from '@/lib/billing/activity-rollup/marks'
import { markStaleHours } from '@/lib/billing/activity-rollup/pass'
import { ACTIVITY_ROLLUP_VERSION, readRollupState } from '@/lib/billing/activity-rollup/state'
import {
  planRollupRead,
  readRollupActivityBreakdown,
  readRollupActivityDays,
} from '@/lib/billing/core/organization-activity-rollup-queries'
import { reopenExecutionLogForNextPause } from '@/lib/workflows/executor/reopen-execution-log'
import { runCleanupLogs } from '@/background/cleanup-logs'

holder.database = database
registerRollupFixture()

describe('organization activity rollup', () => {
  it('names a workflow deleted after its cells were computed as deleted', async () => {
    await connection.unsafe(`
      DELETE FROM workflow WHERE id = 'wf3';
      UPDATE workflow_execution_logs SET workflow_id = NULL WHERE workflow_id = 'wf3';
    `)
    await expectEquivalent()
  }, 120_000)

  it('attributes a workspace to the organization it belongs to now', async () => {
    await connection.unsafe(`UPDATE workspace SET organization_id = 'org-b' WHERE id = 'ws3'`)
    await expectEquivalent()
  }, 120_000)

  it('recomputes the hours a retention delete removed runs from', async () => {
    await runCleanupLogs({
      workspaceIds: ['ws1', 'ws2'],
      retentionHours: 200 * 24,
      label: 'rollup-test',
      plan: 'pro',
      runGlobalHousekeeping: false,
    })
    const [{ remaining }] = await connection.unsafe<{ remaining: number }[]>(
      `SELECT count(*)::int AS remaining FROM workflow_execution_logs
       WHERE workspace_id IN ('ws1', 'ws2') AND started_at < (now() AT TIME ZONE 'UTC') - interval '200 days'`
    )
    expect(remaining).toBe(0)
    await runPass()
    await expectEquivalent()
  }, 120_000)

  it('picks up a late end of an old run', async () => {
    const run = await oneLog(
      `status = 'paused' AND started_at < (now() AT TIME ZONE 'UTC') - interval '3 days'`
    )
    await connection.unsafe(
      `UPDATE workflow_execution_logs SET status = 'completed', total_duration_ms = 4242,
         ended_at = ${SCANNABLE_END} WHERE id = $1`,
      [run.id]
    )
    await runPass()
    await expectEquivalent()
  }, 120_000)

  it('picks up a run inserted late into an hour already computed', async () => {
    await insertLogs([
      {
        id: 'late-insert',
        workspace_id: 'ws2',
        workflow_id: 'wf8',
        trigger: 'api',
        status: 'failed',
        started_at: stamp(NOW_HOUR - 20 * DAY + 1234, 5),
        total_duration_ms: 777,
        ended_at: stamp(Date.now(), 0),
      },
    ])
    await runPass()
    await expectEquivalent()
  }, 120_000)

  it('recomputes a reopened run, which has no end to find it by', async () => {
    const run = await oneLog(
      `status = 'completed' AND total_duration_ms > 0 AND workflow_id IS NOT NULL
       AND started_at < (now() AT TIME ZONE 'UTC') - interval '5 days'`
    )
    await database.transaction((tx) => reopenExecutionLogForNextPause(tx, run.execution_id))
    await runPass()
    await expectEquivalent()
  }, 120_000)

  it('rechecks an unfinished run that later finishes without a late end', async () => {
    const run = await oneLog(
      `status = 'running' AND started_at < (now() AT TIME ZONE 'UTC') - interval '3 days'`
    )
    // A completion written late but stamped with its real, early end.
    await connection.unsafe(
      `UPDATE workflow_execution_logs SET status = 'completed', total_duration_ms = 1800,
         ended_at = started_at + interval '30 minutes' WHERE id = $1`,
      [run.id]
    )
    await connection.unsafe(
      `UPDATE activity_rollup_inflight SET next_check_at = now() - interval '1 second'`
    )
    await runPass()
    await expectEquivalent()
  }, 120_000)

  it('marks a late-committing completion so its computed hour reads live', async () => {
    const run = await oneLog(
      `status = 'running' AND started_at < (now() AT TIME ZONE 'UTC') - interval '3 days'`
    )
    await database.transaction(async (tx) => {
      const [finished] = await tx
        .update(schema.workflowExecutionLogs)
        .set({
          status: 'completed',
          totalDurationMs: 1800,
          endedAt: sql`${schema.workflowExecutionLogs.startedAt} + interval '30 minutes'`,
        })
        .where(eq(schema.workflowExecutionLogs.id, run.id))
        .returning()
      if (!finished) throw new Error('No run to finish')
      await markFinishedRunsDirty(tx, [finished])
    })
    await expectEquivalent()
    await runPass()
    await expectEquivalent()
  }, 120_000)

  it('runs one pass at a time and rewrites nothing when run again', async () => {
    /** Parks the first pass mid-read, lease held, so the second one certainly overlaps it. */
    const PARKED_PASS_LOCK = 7_101_983
    const hour = await reopenLastSettledHour()
    await gateHour(hour, `PERFORM pg_advisory_xact_lock_shared(${PARKED_PASS_LOCK});`)
    let lockHolder: Awaited<ReturnType<typeof connection.reserve>> | undefined
    let first: ReturnType<typeof runPass> | undefined
    try {
      lockHolder = await connection.reserve()
      await lockHolder`SELECT pg_advisory_lock(${PARKED_PASS_LOCK})`
      first = runPass()
      await expect
        .poll(async () => {
          const [{ parked }] = await connection<{ parked: number }[]>`
            SELECT count(*)::int AS parked FROM pg_locks
            WHERE locktype = 'advisory' AND objid = ${PARKED_PASS_LOCK} AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
          return parked
        })
        .toBe(1)
      expect((await runPass()).status).toBe('leased')
      await lockHolder`SELECT pg_advisory_unlock(${PARKED_PASS_LOCK})`
      expect((await first).status).toBe('ran')
    } finally {
      try {
        if (lockHolder) await lockHolder`SELECT pg_advisory_unlock_all()`
      } finally {
        lockHolder?.release()
        await first?.catch(() => {})
        await ungateHour()
      }
    }
    const before = await connection.unsafe(
      `SELECT * FROM workflow_activity_hourly ORDER BY 1, 2, 3, 4`
    )
    await runPass()
    expect(
      await connection.unsafe(`SELECT * FROM workflow_activity_hourly ORDER BY 1, 2, 3, 4`)
    ).toEqual(before)
  }, 120_000)

  it('serves the hours after fresh_through live', async () => {
    // Four hours back keeps the lag under the six-hour bound even if the run crosses an hour.
    const freshThrough = NOW_HOUR - 4 * HOUR
    const at = new Date(freshThrough).toISOString()
    await connection`UPDATE activity_rollup_state SET fresh_through = ${at}::timestamptz AT TIME ZONE 'UTC'`
    await connection`DELETE FROM workflow_activity_hourly
      WHERE bucket_start >= ${at}::timestamptz AT TIME ZONE 'UTC'`
    expect(
      planRollupRead(
        await readRollupState(),
        { from: new Date(NOW.getTime() - 7 * DAY), to: NOW },
        NOW
      )?.rollup?.to.getTime()
    ).toBe(freshThrough)
    await expectEquivalent()
    expect((await runPass()).finalizedHours).toBe(1)
  }, 120_000)

  it('falls back to the source for a window reaching before an unfinished backfill', async () => {
    const coverageStart = NOW_HOUR - 60 * DAY
    const at = new Date(coverageStart).toISOString()
    await connection`UPDATE activity_rollup_state SET backfill_completed_at = NULL,
      coverage_start = ${at}::timestamptz AT TIME ZONE 'UTC'`
    await connection`DELETE FROM workflow_activity_hourly
      WHERE bucket_start < ${at}::timestamptz AT TIME ZONE 'UTC'`
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).toBeNull()
    await runPass()
    expect((await readRollupState())?.backfillCompletedAt).not.toBeNull()
    await expectEquivalent()
  }, 180_000)

  it('ignores cells of another version, and a newer pass rebuilds them', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET version = ${ACTIVITY_ROLLUP_VERSION + 1};
       UPDATE workflow_activity_hourly SET runs = runs * 2, completed = completed + 1`
    )
    expect((await runPass()).status).toBe('newer-version')
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).toBeNull()
    await expectEquivalent(undefined, { served: false })
    await connection.unsafe(
      `UPDATE activity_rollup_state SET version = ${ACTIVITY_ROLLUP_VERSION - 1}`
    )
    const rebuilt = await runPass()
    expect(rebuilt.backfillComplete).toBe(true)
    await expectEquivalent()
  }, 300_000)

  it('leaves an hour to the next pass when its write fails after the replica read', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET version = ${ACTIVITY_ROLLUP_VERSION - 1}`
    )
    const [{ hour }] = await connection.unsafe<{ hour: string }[]>(
      `SELECT to_char(h, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS hour FROM (
         SELECT DISTINCT date_trunc('hour', started_at) AS h FROM workflow_execution_logs
         WHERE started_at < (now() AT TIME ZONE 'UTC') - interval '30 days' ORDER BY 1 DESC OFFSET 3 LIMIT 1
       ) hours`
    )
    const failing = new Date(hour)
    await connection.unsafe(`
      CREATE FUNCTION fail_rollup_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Synthetic rollup write failure'; END $$;
      CREATE TRIGGER fail_rollup_write BEFORE INSERT ON workflow_activity_hourly
        FOR EACH ROW WHEN (NEW.bucket_start = '${failing.toISOString().replace('T', ' ').slice(0, 19)}')
        EXECUTE FUNCTION fail_rollup_write();
    `)
    try {
      await expect(runPass()).rejects.toThrow()
      const crashed = await readRollupState()
      expect(crashed?.coverageStart?.getTime()).toBeGreaterThan(failing.getTime())
      expect(crashed?.leaseOwner).toBeNull()
    } finally {
      await connection.unsafe(
        `DROP TRIGGER fail_rollup_write ON workflow_activity_hourly; DROP FUNCTION fail_rollup_write()`
      )
    }
    expect((await runPass()).backfillComplete).toBe(true)
    await expectEquivalent()
  }, 300_000)
  it('rebuilds when the coverage is cleared by hand, even after a completed backfill', async () => {
    await connection.unsafe(`UPDATE activity_rollup_state SET coverage_start = NULL`)
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).toBeNull()
    const rebuilt = await runPass()
    expect(rebuilt).toMatchObject({ reset: 'coverage', backfillComplete: true })
    await expectEquivalent()
  }, 300_000)

  it('finds no stale hours in a workflow deleted after its cells were computed', async () => {
    await connection.unsafe(`
      DELETE FROM workflow WHERE id = 'wf1';
      UPDATE workflow_execution_logs SET workflow_id = NULL WHERE workflow_id = 'wf1';
    `)
    const state = await readRollupState()
    if (!state?.coverageStart || !state.freshThrough) throw new Error('No coverage')
    const covered = { from: state.coverageStart, to: state.freshThrough }
    expect(await markStaleHours('ws1', covered)).toBe(0)
  }, 300_000)

  it('leaves a stale hour already marked dirty to its pending recompute', async () => {
    const state = await readRollupState()
    if (!state?.coverageStart || !state.freshThrough) throw new Error('No coverage')
    const covered = { from: state.coverageStart, to: state.freshThrough }
    const [cell] = await connection.unsafe<{ hour: string }[]>(
      `UPDATE workflow_activity_hourly SET runs = runs + 1
       WHERE ctid = (SELECT ctid FROM workflow_activity_hourly WHERE workspace_id = 'ws2' LIMIT 1)
       RETURNING bucket_start::text AS hour`
    )
    if (!cell) throw new Error('No ws2 cell')
    await connection.unsafe(
      `INSERT INTO activity_rollup_dirty VALUES ('ws2', $1::timestamp, now() + interval '1 hour')`,
      [cell.hour]
    )
    expect(await markStaleHours('ws2', covered)).toBe(0)
    await connection.unsafe(`UPDATE activity_rollup_dirty SET due_at = now()`)
    await runPass()
    expect(await markStaleHours('ws2', covered)).toBe(0)
    await expectEquivalent()
  }, 300_000)

  it('marks every late end tied at a scan boundary when the scan catches up in batches', async () => {
    const state = await readRollupState()
    if (!state?.coverageStart) throw new Error('No coverage')
    const end = stamp(Date.now() - 10 * 60 * 1000, 123)
    await insertLogs(
      Array.from({ length: 7 }, (_, i) => ({
        id: `tied-${i}`,
        workspace_id: i % 2 ? 'ws1' : 'ws2',
        workflow_id: null,
        trigger: 'api',
        status: 'completed',
        started_at: stamp(NOW_HOUR - (20 + i) * DAY + 1000, i),
        total_duration_ms: 100 + i,
        ended_at: end,
      }))
    )
    await connection.unsafe(
      `UPDATE activity_rollup_state SET last_end_scan = $1::timestamp - interval '1 hour'`,
      [end]
    )
    await runPass(NOW, { lateEndBatchRows: 3 })
    await expectEquivalent()
  }, 300_000)

  it('stops marking during a maintenance gap and rebuilds when maintenance resumes', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET maintained_at = now() - interval '7 hours'`
    )
    await connection.unsafe(`DELETE FROM activity_rollup_dirty`)
    await runCleanupLogs({
      workspaceIds: ['ws4'],
      retentionHours: 60 * 24,
      label: 'rollup-gap-test',
      plan: 'pro',
      runGlobalHousekeeping: false,
    })
    const [{ marks }] = await connection.unsafe<{ marks: number }[]>(
      `SELECT count(*)::int AS marks FROM activity_rollup_dirty`
    )
    expect(marks).toBe(0)
    expect((await runPass()).reset).toBe('maintenance-gap')
    await expectEquivalent()
  }, 300_000)

  it('still rebuilds after a gap when the pass that found it failed before its reset', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET maintained_at = now() - interval '7 hours'`
    )
    await connection.unsafe(`
      CREATE FUNCTION fail_rollup_reset() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Synthetic reset failure'; END $$;
      CREATE TRIGGER fail_rollup_reset BEFORE DELETE ON activity_rollup_blocked
        FOR EACH STATEMENT EXECUTE FUNCTION fail_rollup_reset();
    `)
    try {
      await expect(runPass()).rejects.toThrow()
    } finally {
      await connection.unsafe(`
        DROP TRIGGER fail_rollup_reset ON activity_rollup_blocked;
        DROP FUNCTION fail_rollup_reset();
      `)
    }
    expect((await runPass()).reset).toBe('maintenance-gap')
    await expectEquivalent()
  }, 300_000)

  it('judges the maintenance gap by the database clock, not a worker clock behind it', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET maintained_at = now() - interval '6 hours 10 minutes'`
    )
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 60 * 60 * 1000 })
    try {
      expect((await runPass(new Date())).reset).toBe('maintenance-gap')
    } finally {
      vi.useRealTimers()
    }
    await expectEquivalent()
  }, 300_000)

  it('keeps the heartbeat through a failing step and counts the failures instead of rebuilding', async () => {
    const state = await readRollupState()
    if (!state?.freshThrough) throw new Error('No coverage')
    await connection`UPDATE activity_rollup_state SET maintained_at = now() - interval '5 hours'`
    await connection`INSERT INTO activity_rollup_dirty
      VALUES ('ws1', ${state.freshThrough.toISOString()}::timestamptz AT TIME ZONE 'UTC' - interval '1 hour', now())
      ON CONFLICT (workspace_id, bucket_start) DO UPDATE SET due_at = excluded.due_at`
    await connection.unsafe(`
      -- One failing mark is isolated, so the step is failed through the queue prune's DELETE.
      CREATE FUNCTION fail_mark_prune() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Synthetic step failure'; END $$;
      CREATE TRIGGER fail_mark_prune BEFORE DELETE ON activity_rollup_dirty
        FOR EACH STATEMENT EXECUTE FUNCTION fail_mark_prune();
    `)
    try {
      await expect(runPass()).rejects.toThrow()
      const failed = await readRollupState()
      expect(failed?.failedPasses).toBe(1)
      expect(Date.now() - (failed?.maintainedAt?.getTime() ?? 0)).toBeLessThan(60 * 1000)
    } finally {
      await connection.unsafe(`
        DROP TRIGGER fail_mark_prune ON activity_rollup_dirty;
        DROP FUNCTION fail_mark_prune();
      `)
    }
    await runPass()
    expect((await readRollupState())?.failedPasses).toBe(0)
    await expectEquivalent()
  }, 300_000)

  it('leaves an hour the pass ran out of budget paging for the next pass, without a backoff', async () => {
    const hour = await reopenLastSettledHour()
    // Every bounded hour read of that hour takes a second and then times out.
    await gateHour(
      hour,
      `PERFORM pg_sleep(1);
      RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE = '57014';`
    )
    try {
      const deferred = await runPass(NOW, { budgetMs: 1500 })
      expect(deferred).toMatchObject({ finalizedHours: 0, blockedHours: 0 })
      expect(await blockedAttempts(hour)).toBe(0)
    } finally {
      await ungateHour()
    }
    // Paging it again is not a retry: a pass that dies paging it counts no attempt.
    await gateHour(hour, `RAISE EXCEPTION 'Synthetic connection loss';`)
    try {
      await expect(runPass()).rejects.toThrow()
      expect(await blockedAttempts(hour)).toBe(0)
      const [held] = await connection.unsafe<{ held: boolean }[]>(
        `SELECT retry_at > now() + interval '1 minute' AS held FROM activity_rollup_blocked
         WHERE bucket_start = $1::timestamp`,
        [hour]
      )
      expect(held?.held).toBe(true)
    } finally {
      await ungateHour()
    }
    await connection.unsafe(`UPDATE activity_rollup_blocked SET retry_at = now()`)
    expect(await runPass()).toMatchObject({ finalizedHours: 1, blockedHours: 0 })
    await expectEquivalent()
  }, 300_000)

  it('counts a deferred hour as a retry once passes keep failing, so it backs off', async () => {
    const hour = await reopenLastSettledHour()
    await connection.unsafe(
      `INSERT INTO activity_rollup_blocked VALUES ($1::timestamp, 0, now())`,
      [hour]
    )
    await connection.unsafe(`UPDATE activity_rollup_state SET failed_passes = 3`)
    await gateHour(hour, `RAISE EXCEPTION 'Synthetic crash';`)
    try {
      await expect(runPass()).rejects.toThrow()
      expect(await blockedAttempts(hour)).toBe(1)
    } finally {
      await ungateHour()
    }
    await connection.unsafe(`UPDATE activity_rollup_blocked SET retry_at = now()`)
    expect(await runPass()).toMatchObject({ finalizedHours: 1, blockedHours: 0 })
    expect((await readRollupState())?.failedPasses).toBe(0)
  }, 300_000)

  it('counts a pass that died holding the lease as failed, so a deferred hour backs off', async () => {
    const hour = await reopenLastSettledHour()
    await connection.unsafe(
      `INSERT INTO activity_rollup_blocked VALUES ($1::timestamp, 0, now())`,
      [hour]
    )
    // Two passes threw; a third was killed paging the hour, so its lease was never released.
    await connection.unsafe(
      `UPDATE activity_rollup_state SET failed_passes = 2, lease_owner = 'killed-pass',
        lease_expires_at = now() - interval '1 second'`
    )
    await gateHour(hour, `RAISE EXCEPTION 'Synthetic crash';`)
    try {
      await expect(runPass()).rejects.toThrow()
      expect(await blockedAttempts(hour)).toBe(1)
    } finally {
      await ungateHour()
    }
    await connection.unsafe(`UPDATE activity_rollup_blocked SET retry_at = now()`)
    expect(await runPass()).toMatchObject({ finalizedHours: 1, blockedHours: 0 })
    expect((await readRollupState())?.failedPasses).toBe(0)
  }, 300_000)

  it('commits a retry backoff before the retry, so a retry that dies still backs off', async () => {
    const hour = await reopenLastSettledHour()
    await connection.unsafe(
      `INSERT INTO activity_rollup_blocked VALUES ($1::timestamp, 1, now())`,
      [hour]
    )
    await gateHour(hour, `RAISE EXCEPTION 'Synthetic connection loss';`)
    try {
      await expect(runPass()).rejects.toThrow()
    } finally {
      await ungateHour()
    }
    const [row] = await connection.unsafe<{ attempts: number; waiting: boolean }[]>(
      `SELECT attempts, retry_at > now() + interval '15 minutes' AS waiting
       FROM activity_rollup_blocked WHERE bucket_start = $1::timestamp`,
      [hour]
    )
    expect(row).toEqual({ attempts: 2, waiting: true })
    await connection.unsafe(`UPDATE activity_rollup_blocked SET retry_at = now()`)
    expect(await runPass()).toMatchObject({ finalizedHours: 1, blockedHours: 0 })
    await expectEquivalent()
  }, 300_000)

  it('isolates a dirty cell that keeps failing, serves its hour live, and retries it later', async () => {
    const state = await readRollupState()
    const coverageStart = state?.coverageStart
    const freshThrough = state?.freshThrough
    if (!coverageStart || !freshThrough) throw new Error('No coverage')
    const latestCoveredRun = async (workspaceId: string) => {
      const [row] = await connection.unsafe<{ id: string; hour: string }[]>(
        `SELECT id, to_char(date_trunc('hour', started_at), 'YYYY-MM-DD HH24:MI:SS') AS hour
         FROM workflow_execution_logs
         WHERE workspace_id = $1 AND started_at >= $2::timestamptz AT TIME ZONE 'UTC'
           AND started_at < $3::timestamptz AT TIME ZONE 'UTC' - interval '1 day'
         ORDER BY started_at DESC LIMIT 1`,
        [workspaceId, coverageStart.toISOString(), freshThrough.toISOString()]
      )
      return row
    }
    const stale = await latestCoveredRun('ws2')
    const healthy = await latestCoveredRun('ws1')
    if (!stale || !healthy) throw new Error('No covered runs to mark')
    // Deleting a covered run leaves its stored cell stale; the trigger below makes its recompute fail.
    await connection.unsafe(`DELETE FROM workflow_execution_logs WHERE id = $1`, [stale.id])
    await connection.unsafe(
      `INSERT INTO activity_rollup_dirty VALUES ('ws2', $1::timestamp, now()), ('ws1', $2::timestamp, now())
       ON CONFLICT (workspace_id, bucket_start) DO UPDATE SET due_at = excluded.due_at`,
      [stale.hour, healthy.hour]
    )
    await connection.unsafe(`
      CREATE FUNCTION fail_cell_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF coalesce(NEW.workspace_id, OLD.workspace_id) = 'ws2'
          AND coalesce(NEW.bucket_start, OLD.bucket_start) = '${stale.hour}'::timestamp THEN
          RAISE EXCEPTION 'Synthetic recompute failure';
        END IF;
        RETURN coalesce(NEW, OLD);
      END $$;
      CREATE TRIGGER fail_cell_write BEFORE INSERT OR UPDATE OR DELETE ON workflow_activity_hourly
        FOR EACH ROW EXECUTE FUNCTION fail_cell_write();
    `)
    const mark = async (workspaceId: string, hour: string) => {
      const [row] = await connection.unsafe<{ attempts: number; waiting: boolean }[]>(
        `SELECT attempts, due_at > now() + interval '5 minutes' AS waiting FROM activity_rollup_dirty
         WHERE workspace_id = $1 AND bucket_start = $2::timestamp`,
        [workspaceId, hour]
      )
      return row ?? null
    }
    try {
      expect((await runPass()).status).toBe('ran')
      expect(await mark('ws1', healthy.hour)).toBeNull()
      expect(await mark('ws2', stale.hour)).toEqual({ attempts: 1, waiting: true })
      await expectEquivalent()
      // Only the marked workspace's hour is read live: another workspace's cell there still serves.
      const legacy = await legacySummary(longWindow(), 'UTC')
      await connection.unsafe(
        `INSERT INTO workflow_activity_hourly (workspace_id, bucket_start, workflow_id, trigger, runs,
           completed, failed, cancelled, in_flight, duration_sum_ms, duration_count)
         VALUES ('ws1', $1::timestamp, 'probe', 'probe', 1000, 0, 0, 0, 0, 0, 0)`,
        [stale.hour]
      )
      try {
        expect((await servedSummary(longWindow(), 'UTC', {})).totals.workflowRuns).toBe(
          legacy.totals.workflowRuns + 1000
        )
      } finally {
        await connection.unsafe(`DELETE FROM workflow_activity_hourly WHERE workflow_id = 'probe'`)
      }
    } finally {
      await connection.unsafe(`
        DROP TRIGGER fail_cell_write ON workflow_activity_hourly;
        DROP FUNCTION fail_cell_write();
      `)
    }
    await connection.unsafe(`UPDATE activity_rollup_dirty SET due_at = now()`)
    await runPass()
    expect(await mark('ws2', stale.hour)).toBeNull()
    await expectEquivalent()
  }, 300_000)

  it('marks a cell whose in-flight recheck keeps failing dirty, so its hour reads live', async () => {
    const state = await readRollupState()
    const coverageStart = state?.coverageStart
    const freshThrough = state?.freshThrough
    if (!coverageStart || !freshThrough) throw new Error('No coverage')
    const [run] = await connection.unsafe<{ id: string; hour: string }[]>(
      `SELECT id, to_char(date_trunc('hour', started_at), 'YYYY-MM-DD HH24:MI:SS') AS hour
       FROM workflow_execution_logs
       WHERE workspace_id = 'ws1' AND status IN ('running', 'paused', 'pending', 'redacting')
         AND started_at >= $1::timestamptz AT TIME ZONE 'UTC'
         AND started_at < $2::timestamptz AT TIME ZONE 'UTC'
       ORDER BY started_at DESC LIMIT 1`,
      [coverageStart.toISOString(), freshThrough.toISOString()]
    )
    if (!run) throw new Error('No unfinished covered run')
    // Finishes early, so only its in-flight recheck can see the change.
    await connection.unsafe(
      `UPDATE workflow_execution_logs SET status = 'completed', total_duration_ms = 1234,
         ended_at = started_at + interval '20 minutes' WHERE id = $1`,
      [run.id]
    )
    await connection.unsafe(
      `INSERT INTO activity_rollup_inflight VALUES ('ws1', $1::timestamp, now(), 0)
       ON CONFLICT (workspace_id, bucket_start) DO UPDATE SET next_check_at = now()`,
      [run.hour]
    )
    await connection.unsafe(`
      CREATE FUNCTION fail_inflight_cell() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF coalesce(NEW.workspace_id, OLD.workspace_id) = 'ws1'
          AND coalesce(NEW.bucket_start, OLD.bucket_start) = '${run.hour}'::timestamp THEN
          RAISE EXCEPTION 'Synthetic recompute failure';
        END IF;
        RETURN coalesce(NEW, OLD);
      END $$;
      CREATE TRIGGER fail_inflight_cell BEFORE INSERT OR UPDATE OR DELETE ON workflow_activity_hourly
        FOR EACH ROW EXECUTE FUNCTION fail_inflight_cell();
    `)
    try {
      expect((await runPass()).status).toBe('ran')
      const [marked] = await connection.unsafe<{ count: number }[]>(
        `SELECT count(*)::int AS count FROM activity_rollup_dirty
         WHERE workspace_id = 'ws1' AND bucket_start = $1::timestamp`,
        [run.hour]
      )
      expect(marked?.count).toBe(1)
      await expectEquivalent()
    } finally {
      await connection.unsafe(`
        DROP TRIGGER fail_inflight_cell ON workflow_activity_hourly;
        DROP FUNCTION fail_inflight_cell();
      `)
    }
    await connection.unsafe(`UPDATE activity_rollup_dirty SET due_at = now()`)
    await connection.unsafe(`UPDATE activity_rollup_inflight SET next_check_at = now()`)
    await runPass()
    await expectEquivalent()
  }, 300_000)

  it('does not vouch for the corrections when the pass budget cut its queues short', async () => {
    const state = await readRollupState()
    if (!state?.freshThrough) throw new Error('No coverage')
    await connection`UPDATE activity_rollup_state SET corrections_at = now() - interval '1 hour'`
    await connection`INSERT INTO activity_rollup_dirty
      VALUES ('ws1', ${state.freshThrough.toISOString()}::timestamptz AT TIME ZONE 'UTC' - interval '2 hours', now())
      ON CONFLICT (workspace_id, bucket_start) DO UPDATE SET due_at = excluded.due_at`
    await runPass(NOW, { budgetMs: 1 })
    const [row] = await connection.unsafe<{ stale: boolean }[]>(
      `SELECT corrections_at < now() - interval '50 minutes' AS stale FROM activity_rollup_state`
    )
    expect(row?.stale).toBe(true)
    await runPass()
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).not.toBeNull()
  }, 300_000)

  it('stops serving the rollup while no pass has run its correction queues within the bound', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET corrections_at = now() - interval '7 hours'`
    )
    await connection.unsafe(
      `ALTER TABLE activity_rollup_inflight RENAME TO activity_rollup_inflight_off`
    )
    try {
      await expect(runPass()).rejects.toThrow()
    } finally {
      await connection.unsafe(
        `ALTER TABLE activity_rollup_inflight_off RENAME TO activity_rollup_inflight`
      )
    }
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).toBeNull()
    await runPass()
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).not.toBeNull()
    await expectEquivalent()
  }, 300_000)

  it('stops serving the rollup while the late-end scan has fallen behind', async () => {
    await connection.unsafe(
      `UPDATE activity_rollup_state SET last_end_scan = (now() AT TIME ZONE 'UTC') - interval '1 hour'`
    )
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).toBeNull()
    expect(
      await readRollupActivityBreakdown(scopeOf(longWindow()), 'workflow', 'runs', 0)
    ).toBeNull()
    await runPass()
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).not.toBeNull()
    await expectEquivalent()
  }, 300_000)

  it('uses the legacy read when more cells are marked than are worth reading live', async () => {
    const state = await readRollupState()
    if (!state?.freshThrough) throw new Error('No coverage')
    // Past the read's bound of 5,000 marked cells: organization A's workspaces, inside the long
    // window, due only after the test so no pass takes them.
    await connection`INSERT INTO activity_rollup_dirty (workspace_id, bucket_start, due_at)
      SELECT w, ${state.freshThrough.toISOString()}::timestamptz AT TIME ZONE 'UTC' - h * interval '1 hour',
        now() + interval '1 day'
      FROM unnest(ARRAY['ws1', 'ws2', 'ws4']) AS w, generate_series(1, 1700) AS h
      ON CONFLICT (workspace_id, bucket_start) DO NOTHING`
    try {
      expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).toBeNull()
      expect(
        await readRollupActivityBreakdown(scopeOf(longWindow()), 'workflow', 'runs', 0)
      ).toBeNull()
    } finally {
      await connection`DELETE FROM activity_rollup_dirty WHERE due_at > now() + interval '1 hour'`
    }
    expect(await readRollupActivityDays(scopeOf(longWindow()), 'UTC')).not.toBeNull()
    await expectEquivalent()
  }, 300_000)

  it('backs off an hour too heavy to read and keeps the rest of the pass running', async () => {
    const [{ hour }] = await connection.unsafe<{ hour: string }[]>(
      `SELECT to_char(h, 'YYYY-MM-DD HH24:MI:SS') AS hour FROM (
         SELECT DISTINCT date_trunc('hour', started_at) AS h FROM workflow_execution_logs
         WHERE started_at < (now() AT TIME ZONE 'UTC') - interval '30 days'
         ORDER BY 1 DESC OFFSET 2 LIMIT 1
       ) hours`
    )
    await gateHour(
      hour,
      `RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE = '57014';`
    )
    await connection.unsafe(
      `UPDATE activity_rollup_state SET version = ${ACTIVITY_ROLLUP_VERSION - 1}, housekeeping_at = NULL`
    )
    try {
      const blocked = await runPass()
      expect(blocked).toMatchObject({ status: 'ran', blockedHours: 1 })
      expect(await blockedAttempts(hour)).toBe(1)
      const state = await readRollupState()
      expect(state?.housekeepingAt).not.toBeNull()
      expect(state?.coverageStart?.getTime()).toBeGreaterThan(new Date(`${hour}Z`).getTime())

      expect((await runPass()).blockedHours).toBe(1)
      expect(await blockedAttempts(hour)).toBe(1)
    } finally {
      await ungateHour()
    }
    await connection.unsafe(`UPDATE activity_rollup_blocked SET retry_at = now()`)
    const recovered = await runPass()
    expect(recovered).toMatchObject({ blockedHours: 0, backfillComplete: true })
    expect(await blockedAttempts(hour)).toBeNull()
    await expectEquivalent()
  }, 300_000)
})
