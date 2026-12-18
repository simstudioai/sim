/**
 * The usage cost rollup against the real ledger, triggers and fold (SIM-1695). Every read is
 * checked against the ledger's own row-by-row sum, through the rollup path itself (a fallback to
 * the ledger would match trivially), while concurrent writers insert, top up, restamp, backdate
 * and delete rows and the fold and backfill run beside them.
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
  recordCumulativeUsage,
  recordUsage,
  type UsageQueryPeriod,
} from '@/lib/billing/core/usage-log'
import { runUsageRollupMaintenance } from '@/lib/billing/usage-rollup/maintenance'
import { readRolledUpUsageCost, USAGE_ROLLUP_STATE_ID } from '@/lib/billing/usage-rollup/read'
import { checkUsageRollupDrift, verifyUsageRollup } from '@/lib/billing/usage-rollup/verify'
import { toDecimal } from '@/lib/billing/utils/decimal'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const DAY0 = Date.UTC(2026, 2, 1)
const at = (day: number, hours = 0) => new Date(DAY0 + day * DAY_MS + hours * HOUR_MS)

const PERIOD_A = { start: new Date(Date.UTC(2026, 1, 15)), end: new Date(Date.UTC(2026, 2, 15)) }
const PERIOD_B = { start: PERIOD_A.end, end: new Date(Date.UTC(2026, 3, 15)) }

/** Windows with ragged edges, aligned edges, no whole day, and both Stripe periods. */
const WINDOWS: UsageQueryPeriod[] = [
  { start: at(0, 5), end: at(3, 7), source: 'reporting' },
  { start: at(-2), end: at(6), source: 'reporting' },
  { start: at(1, 1), end: at(1, 20), source: 'reporting' },
  { start: at(1, 23.5), end: at(4, 0.5), source: 'reporting' },
  { ...PERIOD_A },
  { ...PERIOD_B },
]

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
  await db.delete(user).where(eq(user.id, userId))
  // The rollup tables have no user key, so the cascade leaves the payers' days and the changes
  // its deletes logged.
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

async function setRollupState(state: {
  complete: boolean
  readsEnabled: boolean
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
  await db
    .insert(usageLogCostRollupState)
    .values({ id: USAGE_ROLLUP_STATE_ID, ...values })
    .onConflictDoUpdate({ target: usageLogCostRollupState.id, set: values })
}

async function readRollupState() {
  const [state] = await db
    .select()
    .from(usageLogCostRollupState)
    .where(eq(usageLogCostRollupState.id, USAGE_ROLLUP_STATE_ID))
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

    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
    await foldAll()
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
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
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)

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
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
    await foldAll()
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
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

    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
    await foldAll()
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)

    // Running the completed backfill again adds nothing.
    await runUsageRollupMaintenance(30_000)
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
  })

  it('logs the deletes cascaded from removing the user who wrote the rows', async () => {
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
    await db.insert(usageLog).values({
      id: generateId(),
      userId: otherUser,
      category: 'model',
      source: 'workflow',
      description: 'cascade',
      cost: '7.00',
      billingEntityType: payer.type,
      billingEntityId: payer.id,
      billingPeriodStart: PERIOD_A.start,
      billingPeriodEnd: PERIOD_A.end,
      createdAt: at(2, 5),
    })
    await foldAll()
    await db.delete(user).where(eq(user.id, otherUser))

    expect(await rollupRowsOf(payer)).toBeGreaterThan(0)
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
    expect(await rolledUpSum(payer, WINDOWS[1])).toBe('3.00')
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
        expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
      })
      expect(await expectExact(payer)).toBe(WINDOWS.length - 1)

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
      expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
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
    const state = await readRollupState()
    expect(state?.backfillCompletedAt).not.toBeNull()
    expect(state?.readsEnabled).toBe(false)
    expect(await expectExact(payer)).toBe(0)

    await setRollupState({ complete: true, readsEnabled: true })
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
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
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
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
      expect((await flagged()).map((mismatch) => mismatch.window)).toEqual(['stripe-period'])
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
    expect(await expectExact(payer)).toBe(WINDOWS.length - 1)
  })
})
