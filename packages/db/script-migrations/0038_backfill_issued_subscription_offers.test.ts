/**
 * The owner-claim backfill's phase reporting, without a database: each phase logs its start,
 * heartbeats while a statement is still running, logs completion or an actionable failure, and
 * stops its heartbeat however the phase ends. Correctness against real PostgreSQL is covered by
 * `apps/sim/lib/billing/issued-subscriptions/offers/backfill.integration.ts`.
 */
import type { Sql } from 'postgres'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockInfo, mockError, claimPages, writeResults, presentIds } = vi.hoisted(() => ({
  mockInfo: vi.fn(),
  mockError: vi.fn(),
  /** What each backfill read answers, in order; a promise lets a test hold a read open. */
  claimPages: [] as Array<Promise<unknown[]> | unknown[]>,
  /** What each batch write answers, in order: its rows, or an error to throw. */
  writeResults: [] as Array<{ id: string; inserted: boolean }[] | Error>,
  /** The claim ids the validation phase finds an offer row for. */
  presentIds: new Set<string>(),
}))

vi.mock('@sim/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), warn: vi.fn(), info: mockInfo, error: mockError }),
}))

vi.mock('@sim/db/legacy-owner-claim-offers', () => ({
  ENTERPRISE_OWNER_CLAIM_EVENT_TYPE: 'enterprise.invite-owner',
  mapOwnerClaim: (event: { id: string }) => ({ id: event.id, status: 'open' }),
  readOwnerClaims: () => claimPages.shift() ?? [],
  withBudget: (_sql: unknown, _budget: unknown, run: (tx: unknown) => unknown) => run(fakeTx),
  writeOwnerClaimOffers: async () => {
    const next = writeResults.shift()
    if (next instanceof Error) throw next
    return next ?? []
  },
}))

/** The validation phase's two statements: the claim-id page, then the offer rows present. */
let validationPages: Array<{ id: string; created_at: string }[]> = []
const fakeTx = (strings: TemplateStringsArray, ...values: unknown[]) => {
  if (strings.join('').includes('FROM issued_subscription_offer')) {
    const ids = values[0] as string[]
    return Promise.resolve(ids.filter((id) => presentIds.has(id)).map((id) => ({ id })))
  }
  return Promise.resolve(validationPages.shift() ?? [])
}

import {
  backfillIssuedSubscriptionOffers,
  OwnerClaimBackfillBatchError,
} from '@sim/db/script-migrations/0038_backfill_issued_subscription_offers'

const sql = {} as Sql

function claim(id: string) {
  return { id, payload: {}, created_at: '2026-01-01 00:00:00' }
}

function logged(mock: typeof mockInfo, message: string) {
  return mock.mock.calls.filter(([text]) => text === message).map(([, fields]) => fields)
}

beforeEach(() => {
  vi.useFakeTimers()
  claimPages.length = 0
  writeResults.length = 0
  presentIds.clear()
  validationPages = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('owner-claim backfill phase reporting', () => {
  it('heartbeats while a read is held open, then stops once both phases complete', async () => {
    let release: (rows: unknown[]) => void = () => undefined
    claimPages.push(
      new Promise<unknown[]>((resolve) => {
        release = resolve
      })
    )
    writeResults.push([{ id: 'claim-1', inserted: true }])
    presentIds.add('claim-1')
    validationPages = [[{ id: 'claim-1', created_at: '2026-01-01 00:00:00' }]]

    const run = backfillIssuedSubscriptionOffers(sql)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(logged(mockInfo, 'Owner claim backfill still running')).toEqual([
      expect.objectContaining({ phase: 'backfill', elapsedMs: 10_000, cursor: null }),
      expect.objectContaining({ phase: 'backfill', elapsedMs: 20_000, cursor: null }),
    ])

    release([claim('claim-1')])
    await expect(run).resolves.toMatchObject({ scanned: 1, inserted: 1, updated: 0 })
    const heartbeats = mockInfo.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockInfo.mock.calls.length).toBe(heartbeats)

    expect(logged(mockInfo, 'Owner claim backfill phase started')).toEqual([
      expect.objectContaining({
        phase: 'backfill',
        statementTimeoutMs: 30_000,
        lockTimeoutMs: 5_000,
      }),
      expect.objectContaining({ phase: 'validation' }),
    ])
    expect(logged(mockInfo, 'Owner claim backfill batch committed')).toEqual([
      expect.objectContaining({
        phase: 'backfill',
        batchRows: 1,
        batchInserted: 1,
        cursor: { createdAt: '2026-01-01 00:00:00', id: 'claim-1' },
      }),
    ])
    expect(logged(mockInfo, 'Owner claim backfill phase completed')).toEqual([
      expect.objectContaining({ phase: 'backfill', scanned: 1 }),
      expect.objectContaining({ phase: 'validation', checked: 1 }),
    ])
    expect(mockError).not.toHaveBeenCalled()
  })

  it('names the refused batch, the committed cursor and the constraint, then stops heartbeating', async () => {
    claimPages.push([claim('claim-1')], [claim('claim-2'), claim('claim-3')])
    writeResults.push(
      [{ id: 'claim-1', inserted: true }],
      Object.assign(new Error('new row violates check constraint'), {
        code: '23514',
        constraint_name: 'issued_subscription_offer_paid_terms_check',
      })
    )

    const failure = backfillIssuedSubscriptionOffers(sql).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    const error = await failure

    expect(error).toBeInstanceOf(OwnerClaimBackfillBatchError)
    expect((error as Error).message).toBe(
      'Owner claim backfill batch of 2 (claims claim-2 to claim-3) failed after cursor 2026-01-01 00:00:00/claim-1: new row violates check constraint (SQLSTATE 23514, constraint issued_subscription_offer_paid_terms_check)'
    )
    expect(logged(mockError, 'Owner claim backfill phase failed')).toEqual([
      expect.objectContaining({
        phase: 'backfill',
        committedCursor: { createdAt: '2026-01-01 00:00:00', id: 'claim-1' },
        scanned: 1,
        inserted: 1,
      }),
    ])
    const calls = mockInfo.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockInfo.mock.calls.length).toBe(calls)
  })

  it('fails validation naming the claims with no offer row, then stops heartbeating', async () => {
    claimPages.push([claim('claim-1'), claim('claim-2')])
    writeResults.push([
      { id: 'claim-1', inserted: true },
      { id: 'claim-2', inserted: true },
    ])
    presentIds.add('claim-1')
    validationPages = [
      [
        { id: 'claim-1', created_at: '2026-01-01 00:00:00' },
        { id: 'claim-2', created_at: '2026-01-01 00:00:00' },
      ],
    ]

    const failure = backfillIssuedSubscriptionOffers(sql).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    const error = await failure

    expect((error as Error).message).toBe(
      '1 owner claims have no offer row after the backfill; rerun it. First: claim-2'
    )
    expect(logged(mockError, 'Owner claim backfill phase failed')).toEqual([
      expect.objectContaining({ phase: 'validation', checked: 2 }),
    ])
    expect(logged(mockInfo, 'Owner claim backfill phase completed')).toEqual([
      expect.objectContaining({ phase: 'backfill', scanned: 2 }),
    ])
    const calls = mockInfo.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockInfo.mock.calls.length).toBe(calls)
  })
})
