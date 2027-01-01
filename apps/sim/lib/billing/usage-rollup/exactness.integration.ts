/**
 * The usage cost rollup against the real ledger, triggers and fold (SIM-1695, SIM-1846). Every read
 * is checked against the ledger's own row-by-row sum, through the rollup path itself (a fallback to
 * the ledger would match trivially), while concurrent writers insert, top up, restamp, backdate and
 * delete rows and the fold and backfill run beside them.
 */

import { db } from '@sim/db'
import {
  usageLog,
  usageLogCostChanges,
  usageLogCostRollupState,
  usageLogDailyCost,
  user,
} from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type BillingEntity,
  getBillingPeriodUsageCost,
  getStampedPeriodRangeUsageCostByUser,
  recordCumulativeUsage,
  recordUsage,
  type UsageQueryPeriod,
} from '@/lib/billing/core/usage-log'
import { runUsageRollupMaintenance } from '@/lib/billing/usage-rollup/maintenance'
import {
  readRolledUpUsageCost,
  readRolledUpWeeks,
  USAGE_ROLLUP_STATE_ID,
  USAGE_ROLLUP_STATE_IDS,
  USAGE_ROLLUP_WEEKS_STATE_ID,
  type UsageRollupStateId,
} from '@/lib/billing/usage-rollup/read'
import { checkUsageRollupDrift, verifyUsageRollup } from '@/lib/billing/usage-rollup/verify'
import { toDecimal } from '@/lib/billing/utils/decimal'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const DAY0 = Date.UTC(2026, 2, 1)
const at = (day: number, hours = 0) => new Date(DAY0 + day * DAY_MS + hours * HOUR_MS)

/**
 * Periods start mid-day, as Stripe's do, so weeks of A start inside day 0 and day 7 and split those
 * days' buckets.
 */
const PERIOD_A = {
  start: new Date(Date.UTC(2026, 1, 15, 9, 17, 31)),
  end: new Date(Date.UTC(2026, 2, 15, 9, 17, 31)),
}
const PERIOD_B = { start: PERIOD_A.end, end: new Date(Date.UTC(2026, 3, 15, 9, 17, 31)) }
const WEEK_MS = 7 * DAY_MS
/** The first week boundary of {@link PERIOD_A} the fixtures write around, inside day 0. */
const WEEK_BOUNDARY = new Date(PERIOD_A.start.getTime() + 2 * WEEK_MS)

/** Windows with ragged edges, aligned edges, no whole day, and both Stripe periods. */
const WINDOWS: UsageQueryPeriod[] = [
  { start: at(0, 5), end: at(3, 7), source: 'reporting' },
  { start: at(-2), end: at(6), source: 'reporting' },
  { start: at(1, 1), end: at(1, 20), source: 'reporting' },
  { start: at(1, 23.5), end: at(4, 0.5), source: 'reporting' },
  { ...PERIOD_A },
  { ...PERIOD_B },
]

/** Every read the rollup serves: each window but the one with no whole day, and A's and B's weeks. */
const ALL_SERVED = WINDOWS.length - 1 + 2

const userId = generateId()
/** Every payer the suite writes for, so teardown can clear their rollup rows too. */
const payerIds: string[] = []

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Usage rollup fixture',
    email: `${userId}@usage-rollup.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await setRollupState({ complete: true, readsEnabled: true })
})

afterAll(async () => {
  // Deleting the user unlinks its ledger rows rather than removing them, and the rollup tables
  // have no user key, so the payers' rows, days and logged changes are cleared by payer.
  await db.delete(usageLog).where(inArray(usageLog.billingEntityId, payerIds))
  await db.delete(user).where(eq(user.id, userId))
  await db.delete(usageLogCostChanges).where(inArray(usageLogCostChanges.billingEntityId, payerIds))
  await db.delete(usageLogDailyCost).where(inArray(usageLogDailyCost.billingEntityId, payerIds))
  await setRollupState({ complete: true, readsEnabled: true })
})

/** A cursor that sorts just before every key of `payer`, so the backfill resumes at its keys. */
const cursorBefore = (payer: BillingEntity) => ({
  cursorEntityType: payer.type,
  cursorEntityId: payer.id,
  cursorPeriodStart: new Date(0),
  cursorPeriodEnd: new Date(DAY_MS),
})

/** Sets both state rows, or the `only` one named. */
async function setRollupState(state: {
  complete: boolean
  readsEnabled: boolean
  only?: UsageRollupStateId
  cursor?: ReturnType<typeof cursorBefore>
}): Promise<void> {
  const values = {
    backfillCompletedAt: state.complete ? new Date() : null,
    readsEnabled: state.readsEnabled,
    cursorEntityType: null,
    cursorEntityId: null,
    cursorPeriodStart: null,
    cursorPeriodEnd: null,
    ...state.cursor,
  }
  for (const id of state.only ? [state.only] : USAGE_ROLLUP_STATE_IDS) {
    await db
      .insert(usageLogCostRollupState)
      .values({ id, ...values })
      .onConflictDoUpdate({ target: usageLogCostRollupState.id, set: values })
  }
}

async function readRollupState(id: UsageRollupStateId = USAGE_ROLLUP_STATE_ID) {
  const [state] = await db
    .select()
    .from(usageLogCostRollupState)
    .where(eq(usageLogCostRollupState.id, id))
  return state
}

/** Runs passes until the backfill reports complete. */
async function backfillAll(): Promise<void> {
  for (;;) {
    if ((await runUsageRollupMaintenance(30_000)).backfillComplete) return
  }
}

/** Drops the payer's folded days, as if its rows predated the triggers. */
async function forgetFoldedDays(payer: BillingEntity): Promise<void> {
  await db
    .delete(usageLogDailyCost)
    .where(
      and(
        eq(usageLogDailyCost.billingEntityType, payer.type),
        eq(usageLogDailyCost.billingEntityId, payer.id)
      )
    )
}

async function insertRows(
  payer: BillingEntity,
  rows: Array<{ cost: string; createdAt: Date; period?: { start: Date; end: Date } }>
): Promise<string[]> {
  const ids = rows.map(() => generateId())
  await db.insert(usageLog).values(
    rows.map((row, index) => {
      const period = row.period ?? (row.createdAt < PERIOD_A.end ? PERIOD_A : PERIOD_B)
      return {
        id: ids[index],
        userId,
        category: 'model' as const,
        source: 'workflow' as const,
        description: 'rollup fixture',
        cost: row.cost,
        billingEntityType: payer.type,
        billingEntityId: payer.id,
        billingPeriodStart: period.start,
        billingPeriodEnd: period.end,
        createdAt: row.createdAt,
      }
    })
  )
  return ids
}

/** The ledger's own sum, row by row, as the read before the rollup computed it. */
async function ledgerSum(payer: BillingEntity, window: UsageQueryPeriod): Promise<string> {
  const range =
    window.source === 'reporting'
      ? sql`created_at >= ${window.start.toISOString()}::timestamp AND created_at < ${window.end.toISOString()}::timestamp`
      : sql`billing_period_start = ${window.start.toISOString()}::timestamp AND billing_period_end = ${window.end.toISOString()}::timestamp`
  const rows = await db.execute<{ cost: string }>(sql`
    SELECT coalesce(sum(cost), 0)::text AS cost FROM usage_log
    WHERE billing_entity_type = ${payer.type} AND billing_entity_id = ${payer.id} AND ${range}`)
  return rows[0]?.cost ?? '0'
}

/** The rollup's answer, read as the ledger read reads it; `null` when it does not serve one. */
async function rolledUpSum(payer: BillingEntity, window: UsageQueryPeriod): Promise<string | null> {
  return db.transaction((tx) => readRolledUpUsageCost(tx, payer, window), {
    accessMode: 'read only',
  })
}

/** Non-zero week totals in a comparable order; a side may hold no row for a week that nets to zero. */
const comparableWeeks = (totals: string[]) =>
  totals
    .map((total) => toDecimal(total))
    .filter((total) => !total.isZero())
    .map((total) => total.toString())
    .sort()

/** The period's cost per week, added up here row by row from the ledger. */
async function ledgerWeeks(payer: BillingEntity, period: { start: Date; end: Date }) {
  const rows = await db
    .select({ cost: usageLog.cost, createdAt: usageLog.createdAt })
    .from(usageLog)
    .where(
      and(
        eq(usageLog.billingEntityType, payer.type),
        eq(usageLog.billingEntityId, payer.id),
        eq(usageLog.billingPeriodStart, period.start)
      )
    )
  const lastWeek = Math.ceil((period.end.getTime() - period.start.getTime()) / WEEK_MS) - 1
  const weeks = new Map<number, ReturnType<typeof toDecimal>>()
  for (const row of rows) {
    const elapsed = Math.floor((row.createdAt.getTime() - period.start.getTime()) / WEEK_MS)
    const week = Math.min(Math.max(elapsed, 0), lastWeek)
    weeks.set(week, (weeks.get(week) ?? toDecimal(0)).plus(toDecimal(row.cost)))
  }
  return comparableWeeks([...weeks.values()].map((total) => total.toString()))
}

/**
 * The rollup's cost per week, or `null` when it does not serve sums by week. Checks on the way that
 * the period total read beside the weeks is the period's own ledger sum.
 */
async function rolledUpWeeks(payer: BillingEntity, period: { start: Date; end: Date }) {
  const weeks = await db.transaction(
    (tx) => readRolledUpWeeks(tx, payer, { start: period.start, cap: period.end }, period.end),
    { accessMode: 'read only' }
  )
  if (!weeks) return null
  expect(toDecimal(weeks[0]?.periodTotal ?? '0').equals(await ledgerSum(payer, period))).toBe(true)
  return comparableWeeks(weeks.map((week) => week.weekTotal))
}

/** Every window's rollup read equals its ledger sum exactly; returns how many the rollup served. */
async function expectExact(payer: BillingEntity): Promise<number> {
  let served = 0
  for (const window of WINDOWS) {
    const [expected, rolledUp, read] = await Promise.all([
      ledgerSum(payer, window),
      rolledUpSum(payer, window),
      getBillingPeriodUsageCost(payer, window),
    ])
    if (rolledUp !== null) {
      served++
      expect(
        toDecimal(rolledUp).equals(toDecimal(expected)),
        `${JSON.stringify(window)}: rollup ${rolledUp}, ledger ${expected}`
      ).toBe(true)
    }
    expect(read).toBe(Number.parseFloat(expected))
  }
  for (const period of [PERIOD_A, PERIOD_B]) {
    const [expected, rolledUp] = await Promise.all([
      ledgerWeeks(payer, period),
      rolledUpWeeks(payer, period),
    ])
    if (rolledUp === null) continue
    served++
    expect(rolledUp).toEqual(expected)
  }
  return served
}

/** Runs passes until the change log is empty, so every change has reached the daily table. */
async function foldAll(): Promise<void> {
  for (;;) {
    await runUsageRollupMaintenance(30_000)
    const [{ pending }] = await db.execute<{ pending: number }>(
      sql`SELECT count(*)::integer AS pending FROM usage_log_cost_changes`
    )
    if (pending === 0) return
  }
}

async function rollupRowsOf(payer: BillingEntity): Promise<number> {
  const [changes, days] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::integer` })
      .from(usageLogCostChanges)
      .where(
        and(
          eq(usageLogCostChanges.billingEntityType, payer.type),
          eq(usageLogCostChanges.billingEntityId, payer.id)
        )
      ),
    db
      .select({ n: sql<number>`count(*)::integer` })
      .from(usageLogDailyCost)
      .where(
        and(
          eq(usageLogDailyCost.billingEntityType, payer.type),
          eq(usageLogDailyCost.billingEntityId, payer.id)
        )
      ),
  ])
  return (changes[0]?.n ?? 0) + (days[0]?.n ?? 0)
}

/** A cost in cents between -0.50 and 9.99, never zero; some refunds are negative. */
function randomCost(seed: number): string {
  const cents = ((seed * 7919) % 1050) - 50
  return ((cents === 0 ? 1 : cents) / 100).toFixed(2)
}

describe('usage cost rollup', () => {
  let payer: BillingEntity

  beforeEach(() => {
    payer = { type: 'organization', id: generateId() }
    payerIds.push(payer.id)
  })

  it('matches the ledger under concurrent writers across day boundaries while folds run', async () => {
    const writers = Array.from({ length: 24 }, (_, writer) =>
      db.transaction(async (tx) => {
        for (let batch = 0; batch < 5; batch++) {
          const seed = writer * 10 + batch
          const day = (seed % 7) - 1
          await tx.insert(usageLog).values(
            [0, 0.0001, 23.9999, 12].map((hours, index) => ({
              id: generateId(),
              userId,
              category: 'model' as const,
              source: 'workflow' as const,
              description: 'concurrent',
              cost: randomCost(seed + index),
              billingEntityType: payer.type,
              billingEntityId: payer.id,
              billingPeriodStart: at(day, hours) < PERIOD_A.end ? PERIOD_A.start : PERIOD_B.start,
              billingPeriodEnd: at(day, hours) < PERIOD_A.end ? PERIOD_A.end : PERIOD_B.end,
              createdAt: at(day, hours),
            }))
          )
        }
      })
    )
    const folds = Array.from({ length: 6 }, () => runUsageRollupMaintenance(30_000))
    await Promise.all([...writers, ...folds])

    expect(await expectExact(payer)).toBe(ALL_SERVED)
    await foldAll()
    expect(await expectExact(payer)).toBe(ALL_SERVED)
  })

  it('counts late rows in folded days, top-ups, restamps, moved rows, refunds and deletes', async () => {
    const ids = await insertRows(
      payer,
      Array.from({ length: 30 }, (_, index) => ({
        cost: randomCost(index),
        createdAt: at(index % 6, (index * 5) % 24),
      }))
    )
    await foldAll()
    expect(await expectExact(payer)).toBe(ALL_SERVED)

    await Promise.all([
      insertRows(payer, [
        { cost: '4.25', createdAt: at(1, 3) },
        { cost: '-1.10', createdAt: at(2, 23.99) },
      ]),
      db
        .update(usageLog)
        .set({ cost: sql`${usageLog.cost} + 2.5` })
        .where(inArray(usageLog.id, ids.slice(0, 5))),
      db
        .update(usageLog)
        .set({ billingPeriodStart: PERIOD_B.start, billingPeriodEnd: PERIOD_B.end })
        .where(inArray(usageLog.id, ids.slice(5, 10))),
      db
        .update(usageLog)
        .set({ createdAt: at(4, 2) })
        .where(inArray(usageLog.id, ids.slice(10, 13))),
      db.delete(usageLog).where(inArray(usageLog.id, ids.slice(13, 18))),
      db
        .update(usageLog)
        .set({ description: 'metadata only' })
        .where(inArray(usageLog.id, ids.slice(18, 22))),
    ])
    expect(await expectExact(payer)).toBe(ALL_SERVED)
    await foldAll()
    expect(await expectExact(payer)).toBe(ALL_SERVED)
  })

  it('serves no read until the backfill adds rows the triggers never saw, then matches', async () => {
    await insertRows(
      payer,
      Array.from({ length: 20 }, (_, index) => ({
        cost: randomCost(index + 100),
        createdAt: at(index % 5, 7),
      }))
    )
    await foldAll()
    // Rows from before the triggers existed are rows whose changes the rollup never received.
    await forgetFoldedDays(payer)
    await setRollupState({ complete: false, readsEnabled: true })
    expect(await expectExact(payer)).toBe(0)

    const backfill = backfillAll()
    const writes = (async () => {
      for (let round = 0; round < 10; round++) {
        const [id] = await insertRows(payer, [
          { cost: randomCost(round + 200), createdAt: at(round % 5, 9) },
        ])
        if (round % 3 === 0) await db.delete(usageLog).where(eq(usageLog.id, id))
      }
    })()
    await Promise.all([backfill, writes])

    expect(await expectExact(payer)).toBe(ALL_SERVED)
    await foldAll()
    expect(await expectExact(payer)).toBe(ALL_SERVED)

    // Running the completed backfill again adds nothing.
    await runUsageRollupMaintenance(30_000)
    expect(await expectExact(payer)).toBe(ALL_SERVED)
  })

  it('keeps the rows, unlinked, and their cost when the user who wrote them is deleted', async () => {
    const otherUser = generateId()
    const now = new Date()
    await db.insert(user).values({
      id: otherUser,
      name: 'Cascade fixture',
      email: `${otherUser}@usage-rollup.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertRows(payer, [{ cost: '3.00', createdAt: at(2, 4) }])
    const otherRowId = generateId()
    await db.insert(usageLog).values({
      id: otherRowId,
      userId: otherUser,
      category: 'model',
      source: 'workflow',
      description: 'deleted actor',
      cost: '7.00',
      billingEntityType: payer.type,
      billingEntityId: payer.id,
      billingPeriodStart: PERIOD_A.start,
      billingPeriodEnd: PERIOD_A.end,
      createdAt: at(2, 5),
    })
    await foldAll()
    await db.delete(user).where(eq(user.id, otherUser))

    expect(
      await db
        .select({ userId: usageLog.userId, cost: usageLog.cost })
        .from(usageLog)
        .where(eq(usageLog.id, otherRowId))
    ).toEqual([{ userId: null, cost: '7.00' }])
    expect(await rollupRowsOf(payer)).toBeGreaterThan(0)
    expect(await expectExact(payer)).toBe(ALL_SERVED)
    expect(await rolledUpSum(payer, WINDOWS[1])).toBe('10.00')
    expect(
      await getStampedPeriodRangeUsageCostByUser(payer, { from: PERIOD_A.start, to: PERIOD_A.end })
    ).toEqual(
      new Map([
        [userId, 3],
        [null, 7],
      ])
    )
  })
  it('counts only the rows a multi-row ON CONFLICT DO NOTHING insert keeps', async () => {
    const eventKey = (n: number) => `usage-rollup:${payer.id}:${n}`
    const entry = (n: number, cost: number) => ({
      category: 'model' as const,
      source: 'workflow' as const,
      description: 'event-keyed',
      cost,
      eventKey: eventKey(n),
    })
    const charge = (entries: ReturnType<typeof entry>[]) =>
      recordUsage({ userId, billingEntity: payer, billingPeriod: PERIOD_A, entries })
    await charge([entry(1, 1.25), entry(2, 2.5)])
    // A replayed key, and one key twice in the same statement: only the first of each is kept.
    await charge([entry(1, 9.99), entry(3, 3.75), entry(3, 5)])

    expect(await ledgerSum(payer, PERIOD_A)).toBe('7.50')
    expect(await rolledUpSum(payer, PERIOD_A)).toBe('7.50')
    await foldAll()
    expect(await rolledUpSum(payer, PERIOD_A)).toBe('7.50')
  })

  it('follows a cumulative charge topped up in place', async () => {
    const charge = (cost: number) =>
      recordCumulativeUsage({
        userId,
        billingEntity: payer,
        billingPeriod: PERIOD_A,
        source: 'workspace-chat',
        model: 'rollup-model',
        eventKey: `usage-rollup:${payer.id}`,
        cost,
      })
    await charge(1.5)
    await foldAll()
    await charge(4)
    await charge(4.75)

    const rows = await db
      .select({ cost: usageLog.cost })
      .from(usageLog)
      .where(eq(usageLog.billingEntityId, payer.id))
    expect(rows).toHaveLength(1)
    expect(toDecimal(await ledgerSum(payer, PERIOD_A)).equals(4.75)).toBe(true)
    expect(toDecimal((await rolledUpSum(payer, PERIOD_A)) ?? '').equals(4.75)).toBe(true)
  })

  it('backfills and reads from one snapshot while a writer is still open', async () => {
    await insertRows(payer, [
      { cost: '2.00', createdAt: at(1, 4) },
      { cost: '3.00', createdAt: at(2, 6) },
    ])
    await foldAll()
    const writer = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
    const insertOpenRow = (tx: postgres.TransactionSql) => tx`
      INSERT INTO usage_log (id, user_id, category, source, description, cost, billing_entity_type,
        billing_entity_id, billing_period_start, billing_period_end, created_at)
      VALUES (${generateId()}, ${userId}, 'model', 'workflow', 'open writer', 6.25, ${payer.type},
        ${payer.id}, ${PERIOD_A.start.toISOString()}::timestamp,
        ${PERIOD_A.end.toISOString()}::timestamp, ${at(2, 3).toISOString()}::timestamp)`
    try {
      // A read while the writer is open sees neither its row nor its logged change.
      await writer.begin(async (tx) => {
        await insertOpenRow(tx)
        expect(await expectExact(payer)).toBe(ALL_SERVED)
      })
      expect(await expectExact(payer)).toBe(ALL_SERVED)

      // The backfill reaches this payer's key while a writer holds the fold off and keeps the
      // change log locked, so the key's difference waits for the commit: read in one snapshot it
      // counts the writer's row once, on both sides; split across two, it would not.
      await forgetFoldedDays(payer)
      await setRollupState({ complete: false, readsEnabled: true, cursor: cursorBefore(payer) })
      let pass: Promise<unknown> = Promise.resolve()
      await writer.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('usage-log-cost-fold', 0))`
        await insertOpenRow(tx)
        await tx`LOCK TABLE usage_log_cost_changes IN EXCLUSIVE MODE`
        pass = runUsageRollupMaintenance(30_000)
        await vi.waitFor(
          async () => {
            const [{ waiting }] = await db.execute<{ waiting: boolean }>(sql`
              SELECT EXISTS (
                SELECT 1 FROM pg_locks
                WHERE NOT granted
                  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                  AND relation = 'usage_log_cost_changes'::regclass
              ) AS waiting`)
            expect(waiting).toBe(true)
          },
          { timeout: 10_000, interval: 25 }
        )
      })
      await pass
      await backfillAll()
      expect(await expectExact(payer)).toBe(ALL_SERVED)
    } finally {
      await writer.end()
    }
  })

  it('keeps reads on the ledger until an operator enables them, which the backfill never does', async () => {
    await insertRows(payer, [{ cost: '4.00', createdAt: at(1, 2) }])
    await setRollupState({ complete: true, readsEnabled: false })
    expect(await expectExact(payer)).toBe(0)

    await setRollupState({ complete: false, readsEnabled: false })
    await backfillAll()
    for (const id of USAGE_ROLLUP_STATE_IDS) {
      const state = await readRollupState(id)
      expect(state?.backfillCompletedAt).not.toBeNull()
      expect(state?.readsEnabled).toBe(false)
    }
    expect(await expectExact(payer)).toBe(0)

    await setRollupState({ complete: true, readsEnabled: true })
    expect(await expectExact(payer)).toBe(ALL_SERVED)
  })

  it('moves cost rolled up in whole days into weeks while totals stay served and exact', async () => {
    const before = (ms: number) => new Date(WEEK_BOUNDARY.getTime() - ms)
    await insertRows(payer, [
      { cost: '1.00', createdAt: at(0) },
      { cost: '2.00', createdAt: before(1) },
      { cost: '4.00', createdAt: WEEK_BOUNDARY },
      { cost: '8.00', createdAt: at(0, 23.9) },
      // Written before its period started and after it ended: the first and the last week.
      { cost: '16.00', createdAt: new Date(PERIOD_A.start.getTime() - 1), period: PERIOD_A },
      { cost: '32.00', createdAt: new Date(PERIOD_A.end.getTime() + DAY_MS), period: PERIOD_A },
      // Same start, other end: in its week, outside the period's own total.
      { cost: '64.00', createdAt: before(1), period: { start: PERIOD_A.start, end: at(90) } },
    ])
    await foldAll()
    expect(await rolledUpWeeks(payer, PERIOD_A)).toEqual(['12', '16', '32', '67'])

    // The buckets as they were before weeks split them: one per payer, period and UTC day.
    await db.execute(sql`
      WITH split AS (
        DELETE FROM usage_log_daily_cost WHERE billing_entity_id = ${payer.id} RETURNING *
      )
      INSERT INTO usage_log_cost_changes
        (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
      SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
             date_trunc('day', day), sum(cost)
      FROM split GROUP BY 1, 2, 3, 4, 5`)
    await foldAll()
    const weeksDiffer = async () =>
      (await rolledUpWeeks(payer, PERIOD_A))?.join() !== (await ledgerWeeks(payer, PERIOD_A)).join()
    expect(await weeksDiffer()).toBe(true)

    const weeksOnly = USAGE_ROLLUP_WEEKS_STATE_ID
    await setRollupState({ complete: false, readsEnabled: true, only: weeksOnly })
    // Totals keep being served from the rollup; only the reads by week go back to the ledger.
    expect(await expectExact(payer)).toBe(ALL_SERVED - 2)
    let done = false
    const backfill = backfillAll().finally(() => {
      done = true
    })
    while (!done) expect(await expectExact(payer)).toBeGreaterThanOrEqual(ALL_SERVED - 2)
    await backfill
    expect(await expectExact(payer)).toBe(ALL_SERVED)
    await foldAll()
    expect(await expectExact(payer)).toBe(ALL_SERVED)
    expect(await weeksDiffer()).toBe(false)
  })

  it('takes a deleted row out of the week it was in when that week starts mid-day', async () => {
    const [id] = await insertRows(payer, [
      { cost: '3.00', createdAt: WEEK_BOUNDARY },
      { cost: '5.00', createdAt: at(0) },
    ])
    await db.delete(usageLog).where(eq(usageLog.id, id))
    expect(await rolledUpWeeks(payer, PERIOD_A)).toEqual(['5'])
    await foldAll()
    expect(await rolledUpWeeks(payer, PERIOD_A)).toEqual(['5'])
  })

  it('stops reads by week when reads of the totals are turned off', async () => {
    await insertRows(payer, [{ cost: '4.00', createdAt: at(1, 2) }])
    expect(await rolledUpWeeks(payer, PERIOD_A)).toEqual(['4'])
    await setRollupState({ complete: true, readsEnabled: false, only: USAGE_ROLLUP_STATE_ID })
    expect(await rolledUpWeeks(payer, PERIOD_A)).toBeNull()
    await setRollupState({ complete: true, readsEnabled: true })
  })

  it('backfills a key found only in the change log', async () => {
    const [id] = await insertRows(payer, [{ cost: '5.00', createdAt: at(3, 1), period: PERIOD_B }])
    await foldAll()
    await forgetFoldedDays(payer)
    // The row's only trace is now the -5.00 its delete logs, which no fold may move.
    await db.delete(usageLog).where(eq(usageLog.id, id))
    await setRollupState({ complete: false, readsEnabled: true, cursor: cursorBefore(payer) })
    const holder = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
    try {
      await holder.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('usage-log-cost-fold', 0))`
        await backfillAll()
      })
    } finally {
      await holder.end()
    }
    expect(await rolledUpSum(payer, PERIOD_B)).not.toBeNull()
    expect(toDecimal((await rolledUpSum(payer, PERIOD_B)) ?? '').isZero()).toBe(true)
    expect(await expectExact(payer)).toBe(ALL_SERVED)
  })

  it("reports drift in today's totals and in the pre-enable verification", async () => {
    const today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
    await insertRows(payer, [
      { cost: '2.25', createdAt: new Date(today.getTime() + HOUR_MS), period: PERIOD_A },
      { cost: '1.75', createdAt: new Date(today.getTime() + 2 * HOUR_MS), period: PERIOD_A },
    ])
    await foldAll()
    const flagged = async () =>
      (await verifyUsageRollup(10_000)).mismatches.filter(
        (mismatch) => mismatch.entity.id === payer.id
      )
    expect(await checkUsageRollupDrift(10_000)).toBe(0)
    expect(await flagged()).toEqual([])

    const corrupt = (delta: string) =>
      db
        .update(usageLogDailyCost)
        .set({ cost: sql`${usageLogDailyCost.cost} + ${delta}::numeric` })
        .where(
          and(eq(usageLogDailyCost.billingEntityId, payer.id), eq(usageLogDailyCost.day, today))
        )
    await corrupt('0.01')
    try {
      expect(await checkUsageRollupDrift(10_000)).toBeGreaterThanOrEqual(1)
      const verification = await verifyUsageRollup(10_000)
      expect(verification.failure).toMatch(/differ from the ledger/)
      // The 30-day window reads its partial last day, today, from the ledger, so only the
      // Stripe period, which reads every day from the rollup, sees the corrupted day.
      expect((await flagged()).map((mismatch) => mismatch.window)).toEqual([
        'stripe-period',
        'stripe-period-weeks',
      ])
    } finally {
      await corrupt('-0.01')
    }
    expect(await flagged()).toEqual([])
  })

  it('verifies the Stripe period before the latest, which is still being invoiced', async () => {
    const today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
    await insertRows(payer, [
      { cost: '6.00', createdAt: at(2, 5), period: PERIOD_A },
      { cost: '2.00', createdAt: new Date(today.getTime() + HOUR_MS), period: PERIOD_B },
    ])
    await foldAll()
    const corrupt = (delta: string) =>
      db
        .update(usageLogDailyCost)
        .set({ cost: sql`${usageLogDailyCost.cost} + ${delta}::numeric` })
        .where(
          and(
            eq(usageLogDailyCost.billingEntityId, payer.id),
            eq(usageLogDailyCost.billingPeriodStart, PERIOD_A.start)
          )
        )
    await corrupt('0.01')
    try {
      const flagged = (await verifyUsageRollup(10_000)).mismatches.filter(
        (mismatch) => mismatch.entity.id === payer.id
      )
      expect(flagged.map(({ window, start }) => ({ window, start }))).toEqual([
        { window: 'stripe-period', start: PERIOD_A.start.toISOString() },
        { window: 'stripe-period-weeks', start: PERIOD_A.start.toISOString() },
      ])
    } finally {
      await corrupt('-0.01')
    }
  })

  it('verifies a payer the rollup lacks entirely, choosing payers from the ledger', async () => {
    const today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
    await insertRows(payer, [
      { cost: '5.00', createdAt: new Date(today.getTime() - 23 * HOUR_MS), period: PERIOD_B },
    ])
    await foldAll()
    await forgetFoldedDays(payer)
    try {
      const verification = await verifyUsageRollup(10_000)
      expect(verification.failure).toMatch(/differ from the ledger/)
      const flagged = verification.mismatches.filter((mismatch) => mismatch.entity.id === payer.id)
      expect(flagged.map((mismatch) => mismatch.window).sort()).toEqual([
        'last-30-days',
        'stripe-period',
        'stripe-period-weeks',
      ])
    } finally {
      await setRollupState({ complete: false, readsEnabled: true, cursor: cursorBefore(payer) })
      await backfillAll()
    }
    expect(
      (await verifyUsageRollup(10_000)).mismatches.filter(
        (mismatch) => mismatch.entity.id === payer.id
      )
    ).toEqual([])
  })

  it('clears the rollup and restarts the backfill when the ledger is truncated', async () => {
    await insertRows(payer, [{ cost: '8.00', createdAt: at(2, 2) }])
    await foldAll()
    // A fold in flight: it holds the fold lock and has written a day it has not committed yet.
    // The truncate's locking as a whole (the fold's advisory lock and the rollup table locks) must
    // make it wait for that fold; this does not tell which of the two locks it waited on.
    const fold = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
    let truncated: Promise<unknown> = Promise.resolve()
    try {
      await fold.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('usage-log-cost-fold', 0))`
        await tx`INSERT INTO usage_log_daily_cost (billing_entity_type, billing_entity_id,
            billing_period_start, billing_period_end, day, cost)
          VALUES (${payer.type}, ${payer.id}, ${PERIOD_B.start.toISOString()}::timestamp,
            ${PERIOD_B.end.toISOString()}::timestamp, ${at(3).toISOString()}::timestamp, 9.99)`
        let settled = false
        truncated = db.execute(sql`TRUNCATE usage_log`).finally(() => {
          settled = true
        })
        // The truncate either waits for the fold or, without its locking, finishes first and
        // leaves the fold's day behind.
        await vi.waitFor(
          async () => {
            const [{ waiting }] = await db.execute<{ waiting: boolean }>(sql`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database()
                  AND wait_event_type = 'Lock' AND query LIKE 'TRUNCATE usage_log%'
              ) AS waiting`)
            expect(waiting || settled).toBe(true)
          },
          { timeout: 10_000, interval: 25 }
        )
      })
      await truncated
    } finally {
      await fold.end()
    }

    const [counts] = await db.execute<{ changes: number; days: number }>(sql`
      SELECT (SELECT count(*)::integer FROM usage_log_cost_changes) AS changes,
             (SELECT count(*)::integer FROM usage_log_daily_cost) AS days`)
    expect(counts).toEqual({ changes: 0, days: 0 })
    const state = await readRollupState()
    expect(state?.backfillCompletedAt).toBeNull()
    expect(state?.cursorEntityId).toBeNull()
    expect(state?.readsEnabled).toBe(true)

    await backfillAll()
    expect((await verifyUsageRollup(10)).failure).toMatch(/Nothing was compared/)
    await insertRows(payer, [{ cost: '1.50', createdAt: at(2, 3) }])
    expect(await expectExact(payer)).toBe(ALL_SERVED)
  })
})
