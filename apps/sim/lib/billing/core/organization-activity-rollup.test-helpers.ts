import * as schema from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, expect } from 'vitest'
import {
  type ActivityRollupPassOptions,
  runActivityRollupPass,
} from '@/lib/billing/activity-rollup/pass'
import {
  ACTIVITY_DIMENSIONS,
  ACTIVITY_SORTS,
  type ActivityScope,
} from '@/lib/billing/core/organization-activity'
import {
  readActivityBreakdown,
  readActivityDays,
} from '@/lib/billing/core/organization-activity-queries'
import {
  readRollupActivityBreakdown,
  readRollupActivityDays,
} from '@/lib/billing/core/organization-activity-rollup-queries'
import { summarizeActivityDays } from '@/lib/billing/core/organization-activity-summary'
import type { ResolvedUsagePeriod } from '@/lib/billing/core/reporting-period'
import {
  resolveUsageAnalyticsWindow,
  resolveUsageBucket,
  type UsageAnalyticsWindow,
  usageBucketTimestamps,
  usageWindowBounds,
} from '@/lib/billing/core/usage-analytics'

const databaseUrl = readTestDatabaseUrl()
const schemaName = `activity_rollup_${generateId().replaceAll('-', '')}`
/**
 * Connection pinned to this file's private schema, with a non-UTC session timezone so a read that
 * leans on it fails.
 */
export const connection = postgres(databaseUrl, {
  max: 4,
  prepare: false,
  fetch_types: false,
  connection: { search_path: schemaName, timezone: 'Pacific/Auckland' },
  onnotice: () => undefined,
})
/** Drizzle client over `connection`, so its queries resolve to the private schema. */
export const database = drizzle(connection, { schema })

/** One hour in milliseconds. */
export const HOUR = 60 * 60 * 1000
/** One day in milliseconds. */
export const DAY = 24 * HOUR
/** Real time: the pass and the marks compare against the database clock. */
export const NOW = new Date()
/** Start of the hour containing `NOW`, in epoch milliseconds. */
export const NOW_HOUR = Math.floor(NOW.getTime() / HOUR) * HOUR

/**
 * Zones the rollup is compared in, covering half-hour, quarter-hour, and southern-hemisphere
 * offsets.
 */
export const TIMEZONES = [
  'UTC',
  'America/Los_Angeles',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Australia/Lord_Howe',
  'Pacific/Chatham',
  'America/Santiago',
]
const STATUSES = ['pending', 'running', 'paused', 'redacting', 'completed', 'failed', 'cancelled']
const TRIGGERS = ['api', 'webhook', 'schedule', 'manual', 'chat', 'mcp']
const WORKSPACES = ['ws1', 'ws2', 'ws3', 'ws4', 'ws5', 'ws6']
/**
 * Each workflow runs in one workspace. The breakdown orders ties by label and id only, so a
 * workflow with runs in two workspaces has two rows the legacy read itself orders arbitrarily.
 */
const WORKFLOWS: Record<string, string[]> = {
  ws1: ['wf1', 'wf2'],
  ws2: ['wf3', 'wf8'],
  ws3: ['wf4'],
  ws4: ['wf5'],
  ws5: ['wf6'],
  ws6: ['wf7'],
}

/** Daylight-saving and offset changes in the matrix's zones, inside the seeded history. */
const TRANSITIONS = [
  '2025-11-02T09:00:00Z',
  '2026-03-08T10:00:00Z',
  '2026-11-01T09:00:00Z',
  '2025-10-04T16:00:00Z',
  '2026-04-04T16:00:00Z',
  '2025-10-04T15:30:00Z',
  '2026-04-04T15:00:00Z',
  '2025-09-27T14:00:00Z',
  '2026-04-04T14:00:00Z',
  '2025-09-07T04:00:00Z',
  '2026-04-05T03:00:00Z',
].map((iso) => new Date(iso).getTime())

/** Deterministic seeded PRNG (mulberry32). */
function random(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const next = random(24)
const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] as T

/** A `timestamp` literal with microseconds: `ms` plus `micro` (0-999). */
export function stamp(ms: number, micro: number): string {
  const iso = new Date(ms).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 23)}${String(micro).padStart(3, '0')}`
}

function seedLogs() {
  const hours = new Set<number>()
  for (let i = 0; i < 150; i++) hours.add(NOW_HOUR - Math.floor(1 + next() * 460 * 24) * HOUR)
  for (const transition of TRANSITIONS) {
    const hour = Math.floor(transition / HOUR) * HOUR
    for (const offset of [-2, -1, 0, 1, 2]) hours.add(hour + offset * HOUR)
  }
  for (let offset = 0; offset <= 12; offset++) hours.add(NOW_HOUR - offset * HOUR)
  const active = [...hours].filter((hour) => hour <= NOW_HOUR)
  const rows = []
  for (let i = 0; i < 2200; i++) {
    const hour = pick(active)
    const edge = next()
    const startedAt =
      edge < 0.15
        ? stamp(hour, 0)
        : edge < 0.3
          ? stamp(hour + HOUR - 1, 999)
          : stamp(hour + Math.floor(next() * HOUR), Math.floor(next() * 1000))
    if (hour === NOW_HOUR && new Date(`${startedAt.replace(' ', 'T')}Z`) > NOW) continue
    const status = pick(STATUSES)
    const duration = next()
    const workspaceId = pick(WORKSPACES)
    rows.push({
      id: `log-${i}`,
      workspace_id: workspaceId,
      workflow_id: next() < 0.1 ? null : pick(WORKFLOWS[workspaceId] ?? []),
      trigger: pick(TRIGGERS),
      status,
      started_at: startedAt,
      total_duration_ms:
        duration < 0.15
          ? null
          : duration < 0.2
            ? -1
            : duration < 0.25
              ? 0
              : Math.floor(next() * 2_000_000),
    })
  }
  return rows
}

/** Bulk-inserts raw execution log rows into the private schema's `workflow_execution_logs`. */
export async function insertLogs(rows: object[]) {
  await connection.unsafe(
    `INSERT INTO workflow_execution_logs (id, workspace_id, workflow_id, execution_id,
       state_snapshot_id, level, trigger, status, started_at, total_duration_ms, ended_at)
     SELECT r.id, r.workspace_id, r.workflow_id, r.id, 'snapshot', 'info', r.trigger, r.status,
       r.started_at, r.total_duration_ms, r.ended_at
     FROM jsonb_to_recordset($1::jsonb) AS r(id text, workspace_id text, workflow_id text,
       trigger text, status text, started_at timestamp, total_duration_ms integer,
       ended_at timestamp)`,
    [JSON.stringify(rows)]
  )
}

/**
 * Nothing writes while a test's pass runs, so the late-end scan needs no margin for commits still
 * in flight, and an end stamped now is consumed by the next pass, as one five minutes old is in
 * production.
 */
const PASS_OPTIONS: ActivityRollupPassOptions = {
  lateEndMarginMs: 0,
  budgetMs: 10 * 60 * 1000,
  backfillRowsPerSecond: 1e12,
  backfillMinGapMs: 0,
}

/** Runs one rollup pass at `now` with no late-end margin and an unthrottled backfill. */
export function runPass(now = NOW, options: Partial<ActivityRollupPassOptions> = {}) {
  return runActivityRollupPass({ ...PASS_OPTIONS, ...options, now: () => now })
}

/** An end stamped as writers stamp one. */
export const SCANNABLE_END = `(now() AT TIME ZONE 'UTC')`

function stripePeriod(start: number, end: number): ResolvedUsagePeriod {
  return {
    start: new Date(start),
    end: new Date(end),
    source: 'stripe',
    anchorDate: null,
    interval: null,
  }
}

/** A billing period starting and ending mid-hour, as a Stripe period does. */
const period = (start: number, end: number): UsageAnalyticsWindow => ({
  kind: 'period',
  period: stripePeriod(start, end),
})

interface Case {
  name: string
  window: UsageAnalyticsWindow
  workspaceId?: string
  organizationId?: string
}

function cases(timezone: string): Case[] {
  const resolve = (preset: 'custom' | '7d' | '30d') =>
    resolveUsageAnalyticsWindow({
      preset,
      customStart: new Date(new Date(NOW.getTime() - 91 * DAY).toISOString().slice(0, 10)),
      customEnd: new Date(NOW.toISOString().slice(0, 10)),
      timezone,
      now: NOW,
      period: stripePeriod(NOW.getTime() - DAY, NOW.getTime()),
    })
  const custom = resolve('custom')
  const trailing = (preset: '7d' | '30d') => resolve(preset)
  return [
    { name: 'custom 92 days', window: custom },
    { name: 'trailing 7d', window: trailing('7d') },
    { name: 'trailing 30d', window: trailing('30d') },
    {
      name: 'mid-hour period',
      window: period(NOW.getTime() - 40 * DAY + 1_043_000, NOW.getTime() + 5 * DAY - 660_000),
    },
    {
      name: '120-day period (weeks)',
      window: period(NOW.getTime() - 120 * DAY + 420_000, NOW.getTime() + HOUR),
    },
    {
      name: '450-day period (months)',
      window: period(NOW.getTime() - 450 * DAY - 780_000, NOW.getTime() - 2 * DAY + 1_740_000),
    },
    { name: 'workspace custom 92 days', window: custom, workspaceId: 'ws2' },
    { name: 'other organization 30d', window: trailing('30d'), organizationId: 'org-b' },
  ]
}

/** The custom 92-day window in UTC, which reaches back past any partial coverage the cases set. */
export function longWindow(): Case {
  const testCase = cases('UTC').find((candidate) => candidate.name === 'custom 92 days')
  if (!testCase) throw new Error('Missing the custom 92-day case')
  return testCase
}

/**
 * The activity scope a case reads: its organization (default `org-a`), optional workspace, and
 * window bounds.
 */
export function scopeOf(testCase: Case): ActivityScope {
  return {
    organizationId: testCase.organizationId ?? 'org-a',
    ...(testCase.workspaceId ? { workspaceId: testCase.workspaceId } : {}),
    ...usageWindowBounds(testCase.window),
  }
}

/**
 * Whether every compared read must come from the rollup. Off only in the cases that make the
 * rollup unusable on purpose, where the use case's fallback to the legacy read is what is checked.
 */
interface Expectation {
  served?: boolean
}

/**
 * The rollup read, or the legacy read the use case falls back to when the rollup cannot serve;
 * asserts it was served unless `served` is false.
 */
export async function servedSummary(
  testCase: Case,
  timezone: string,
  { served = true }: Expectation
) {
  const scope = scopeOf(testCase)
  const bucket = resolveUsageBucket(testCase.window)
  const timestamps = usageBucketTimestamps(testCase.window, bucket, timezone)
  const rollup = await readRollupActivityDays(scope, timezone)
  if (served) expect(rollup, `${testCase.name} in ${timezone} served`).not.toBeNull()
  const days = rollup ?? (await readActivityDays(scope, timezone))
  return summarizeActivityDays(days, timestamps, bucket)
}

/** The summary computed from the legacy raw-log read alone. */
export async function legacySummary(testCase: Case, timezone: string) {
  const scope = scopeOf(testCase)
  const bucket = resolveUsageBucket(testCase.window)
  const timestamps = usageBucketTimestamps(testCase.window, bucket, timezone)
  return summarizeActivityDays(await readActivityDays(scope, timezone), timestamps, bucket)
}

/**
 * Waits for every read, so none outlives the test that started it, then reports the first failure
 * in case order.
 */
async function settleInOrder<T>(reads: Promise<T>[]): Promise<T[]> {
  const values: T[] = []
  for (const result of await Promise.allSettled(reads)) {
    if (result.status === 'rejected') throw result.reason
    values.push(result.value)
  }
  return values
}

/** Every case in each zone, in the order assertions report them. */
function zonedCases(timezones: string[]) {
  return timezones.flatMap((timezone) =>
    cases(timezone).map((testCase) => ({ testCase, timezone }))
  )
}

/**
 * Asserts the served summary equals the legacy summary for every case in each zone. The reads run
 * concurrently; the assertions run once all have settled, in case order.
 */
export async function expectSummariesMatch(timezones: string[], expectation: Expectation = {}) {
  const compared = await settleInOrder(
    zonedCases(timezones).map(async ({ testCase, timezone }) => ({
      label: `${testCase.name} in ${timezone}`,
      served: await servedSummary(testCase, timezone, expectation),
      legacy: await legacySummary(testCase, timezone),
    }))
  )
  for (const { label, served, legacy } of compared) expect(served, label).toEqual(legacy)
}

/**
 * Asserts every breakdown page, for each dimension and sort, matches the legacy read for every case
 * in each zone. Cases read concurrently; the assertions run once all have settled, in case order.
 */
export async function expectBreakdownsMatch(
  timezones: string[],
  { served: mustServe = true }: Expectation = {}
) {
  const compared = await settleInOrder(
    zonedCases(timezones).map(async ({ testCase, timezone }) => {
      const scope = scopeOf(testCase)
      const pages: { label: string; legacy: unknown; rollup: unknown }[] = []
      for (const dimension of ACTIVITY_DIMENSIONS) {
        for (const sort of ACTIVITY_SORTS) {
          for (let page = 0; ; page++) {
            const legacy = await readActivityBreakdown(scope, dimension, sort, page)
            const rollup = await readRollupActivityBreakdown(scope, dimension, sort, page)
            pages.push({
              label: `${testCase.name} ${dimension}/${sort} page ${page} in ${timezone}`,
              legacy,
              rollup,
            })
            if (!legacy.hasMore) break
          }
        }
      }
      return pages
    })
  )
  for (const { label, legacy, rollup } of compared.flat()) {
    if (mustServe) expect(rollup, `${label} served`).not.toBeNull()
    expect(rollup ?? legacy, label).toEqual(legacy)
  }
}

/** Asserts both summaries and breakdowns match the legacy reads. */
export async function expectEquivalent(
  timezones = ['UTC', 'Asia/Kathmandu'],
  expectation: Expectation = {}
) {
  await expectSummariesMatch(timezones, expectation)
  await expectBreakdownsMatch(timezones, expectation)
}

/** A seeded run every compared window sees: in the main organization, inside the last 60 days. */
export async function oneLog(where: string) {
  const [row] = await connection.unsafe<{ id: string; execution_id: string }[]>(
    `SELECT id, execution_id FROM workflow_execution_logs
     WHERE ${where} AND workspace_id IN ('ws1', 'ws2')
       AND started_at > (now() AT TIME ZONE 'UTC') - interval '60 days'
     ORDER BY id LIMIT 1`
  )
  if (!row) throw new Error(`No seeded log matches ${where}`)
  return row
}

/**
 * Moves `fresh_through` back over the newest settled hour and drops its cells, so the next pass
 * finalizes it again. Returns that hour as a `timestamp` literal.
 */
export async function reopenLastSettledHour(): Promise<string> {
  const [row] = await connection.unsafe<{ hour: string }[]>(`
    UPDATE activity_rollup_state SET fresh_through = fresh_through - interval '1 hour'
    RETURNING to_char(fresh_through, 'YYYY-MM-DD HH24:MI:SS') AS hour
  `)
  if (!row) throw new Error('No state')
  await connection.unsafe(
    `DELETE FROM workflow_activity_hourly WHERE bucket_start = $1::timestamp`,
    [row.hour]
  )
  return row.hour
}

/**
 * Puts `workflow_execution_logs` behind a view that runs `action` for every run of `hour` read by a
 * bounded hour read (the only statements bounded at 20s), until {@link ungateHour}.
 */
export async function gateHour(hour: string, action: string): Promise<void> {
  await connection.unsafe(`
    ALTER TABLE workflow_execution_logs RENAME TO workflow_execution_logs_base;
    CREATE FUNCTION hour_gate(started timestamp) RETURNS boolean LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('statement_timeout') = '20s'
        AND started >= '${hour}'::timestamp AND started < '${hour}'::timestamp + interval '1 hour' THEN
        ${action}
      END IF;
      RETURN true;
    END $$;
    CREATE VIEW workflow_execution_logs AS
      SELECT * FROM workflow_execution_logs_base WHERE hour_gate(started_at);
  `)
}

/** The backoff attempts recorded for `hour`, or null when it is not blocked. */
export async function blockedAttempts(hour: string): Promise<number | null> {
  const [row] = await connection.unsafe<{ attempts: number }[]>(
    `SELECT attempts FROM activity_rollup_blocked WHERE bucket_start = $1::timestamp`,
    [hour]
  )
  return row?.attempts ?? null
}

/** Removes the view and function {@link gateHour} installed and restores the base table. */
export async function ungateHour(): Promise<void> {
  await connection.unsafe(`
    DROP VIEW workflow_execution_logs;
    DROP FUNCTION hour_gate(timestamp);
    ALTER TABLE workflow_execution_logs_base RENAME TO workflow_execution_logs;
  `)
}

/**
 * Creates this file's private schema, seeds the logs and chat runs, and runs the first two passes;
 * drops the schema on teardown.
 */
export function registerRollupFixture() {
  beforeAll(async () => {
    await connection.unsafe(`CREATE SCHEMA "${schemaName}"`)
    await connection.unsafe(`
      CREATE TABLE workspace (id text PRIMARY KEY, name text, organization_id text, archived_at timestamp, retired_at timestamp);
      CREATE TABLE workflow (id text PRIMARY KEY, name text);
      CREATE TABLE "user" (id text PRIMARY KEY, name text, image text);
      CREATE TABLE copilot_chats (id text PRIMARY KEY, workspace_id text, organization_id text);
      CREATE TABLE copilot_runs (id text PRIMARY KEY, chat_id text, execution_id text, user_id text,
        started_at timestamp);
      CREATE TABLE paused_executions (LIKE public.paused_executions INCLUDING ALL);
      CREATE TABLE execution_large_values (LIKE public.execution_large_values INCLUDING ALL);
      CREATE TABLE execution_large_value_references
        (LIKE public.execution_large_value_references INCLUDING ALL);
      CREATE TABLE execution_large_value_dependencies
        (LIKE public.execution_large_value_dependencies INCLUDING ALL);
      CREATE TABLE memory (LIKE public.memory INCLUDING ALL);
      CREATE TABLE memory_artifact (LIKE public.memory_artifact INCLUDING ALL);
      CREATE TABLE job_execution_logs (LIKE public.job_execution_logs INCLUDING ALL);
      CREATE TABLE workspace_files (LIKE public.workspace_files INCLUDING ALL);
      CREATE TABLE workflow_execution_logs (LIKE public.workflow_execution_logs INCLUDING ALL);
      CREATE TABLE workflow_activity_hourly (LIKE public.workflow_activity_hourly INCLUDING ALL);
      CREATE TABLE activity_rollup_state (LIKE public.activity_rollup_state INCLUDING ALL);
      CREATE TABLE activity_rollup_dirty (LIKE public.activity_rollup_dirty INCLUDING ALL);
      CREATE TABLE activity_rollup_inflight (LIKE public.activity_rollup_inflight INCLUDING ALL);
      CREATE TABLE activity_rollup_blocked (LIKE public.activity_rollup_blocked INCLUDING ALL);
      INSERT INTO workspace (id, name, organization_id, archived_at) VALUES ('ws1', 'Support', 'org-a', NULL), ('ws2', 'Sales', 'org-a', NULL),
        ('ws3', 'Ops', 'org-a', NULL), ('ws4', 'Archive', 'org-a', now()),
        ('ws5', 'Elsewhere', 'org-b', NULL), ('ws6', 'Private', 'org-foreign', NULL);
      INSERT INTO workflow SELECT 'wf' || i, CASE WHEN i % 3 = 0 THEN 'Same name' ELSE 'Flow ' || i END
        FROM generate_series(1, 8) i;
      INSERT INTO "user" VALUES ('m1', 'Alex', 'alex.png'), ('m2', 'Sam', NULL), ('m3', 'Alex', NULL);
      INSERT INTO copilot_chats VALUES ('c1', 'ws1', NULL), ('c2', 'ws2', NULL), ('c3', NULL, 'org-a'),
        ('c4', 'ws6', NULL), ('c5', 'ws5', NULL);
    `)
    const chatRuns = []
    for (let i = 0; i < 120; i++) {
      const startedAt = NOW_HOUR - Math.floor(next() * 200 * 24) * HOUR + Math.floor(next() * HOUR)
      chatRuns.push({
        id: `run-${i}`,
        chat_id: pick(['c1', 'c2', 'c3', 'c4', 'c5']),
        execution_id: `exec-${Math.floor(i / 2)}`,
        user_id: pick(['m1', 'm2', 'm3', 'gone']),
        started_at: stamp(startedAt, 0),
      })
    }
    await connection.unsafe(
      `INSERT INTO copilot_runs SELECT * FROM jsonb_to_recordset($1::jsonb)
         AS r(id text, chat_id text, execution_id text, user_id text, started_at timestamp)`,
      [JSON.stringify(chatRuns)]
    )
    await insertLogs(seedLogs())

    // The first pass starts the coverage ten hours back and backfills; the second catches up.
    expect((await runPass(new Date(NOW.getTime() - 10 * HOUR))).status).toBe('ran')
    expect((await runPass()).finalizedHours).toBe(10)
  }, 300_000)

  afterAll(async () => {
    await connection.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await connection.end()
  })
}
