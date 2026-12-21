/**
 * Tests for the connector sync scheduler's stale-lock reaper.
 *
 * A hard kill (OOM/SIGKILL) skips `executeSync`'s `catch` and `finally`, so this
 * reaper is the only writer that ever records that failure. These tests pin the
 * shape of the SQL it writes, which is the part no shape-agnostic mock can enforce.
 */

import {
  dbChainMockFns,
  flattenMockConditions,
  hasMockCondition,
  type MockCondition,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import type { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONNECTOR_FAILURE_BACKOFF_CAP_MINUTES,
  CONNECTOR_FAILURE_BACKOFF_STEP_MINUTES,
  CONNECTOR_SYNC_STALE_LOCK_TTL_MS,
  connectorFailureBackoffMinutes,
  MAX_CONSECUTIVE_FAILURES,
} from '@/lib/knowledge/connectors/sync-limits'

const { mockDispatchSync } = vi.hoisted(() => ({
  mockDispatchSync: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@/lib/knowledge/connectors/queue', () => ({ dispatchSync: mockDispatchSync }))
vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

import { GET } from '@/app/api/knowledge/connectors/sync/route'

const { mockVerifyCronAuth } = authInternalMockFns
mockVerifyCronAuth.mockReturnValue(null)

const mockResolveSystemBillingAttribution =
  billingAttributionMockFns.mockResolveSystemBillingAttribution
const mockResolveSystemOrganizationBillingAttribution =
  billingAttributionMockFns.mockResolveSystemOrganizationBillingAttribution
mockResolveSystemBillingAttribution.mockResolvedValue({ workspaceId: 'ws-1' })
mockResolveSystemOrganizationBillingAttribution.mockResolvedValue({
  workspaceId: null,
  organizationId: 'org-1',
})

/** A drizzle `sql` fragment as the shared test mock renders it. */
interface MockSqlFragment {
  values: unknown[]
  toSQL: () => { sql: string; params: unknown[] }
}

function isSqlFragment(value: unknown): value is MockSqlFragment {
  return typeof value === 'object' && value !== null && 'toSQL' in value && 'values' in value
}

function asFragment(value: unknown): MockSqlFragment {
  expect(isSqlFragment(value)).toBe(true)
  return value as MockSqlFragment
}

function renderedSql(value: unknown): string {
  return asFragment(value).toSQL().sql
}

function numericBinds(value: unknown): number[] {
  return asFragment(value).values.filter((v): v is number => typeof v === 'number')
}

/**
 * Asserts one operand is the lock-lease expression rather than a bare column.
 *
 * `sync_lock_lease_at` is written only by lock acquisition and the heartbeat, so
 * it is the lease; `updated_at` moves on every unrelated write and merely used
 * to double as one. It is read through COALESCE rather than backfilled: a plain
 * `lease <= cutoff` is NULL-false, so a row already `syncing` when the column
 * shipped would never be reclaimed at all.
 */
function expectLeaseExpression(value: unknown): void {
  const fragment = asFragment(value)
  expect(fragment.toSQL().sql).toBe('COALESCE(?, ?)')
  expect(fragment.values[0]).toBe(schemaMock.knowledgeConnector.syncLockLeaseAt)
  expect(fragment.values[1]).toBe(schemaMock.knowledgeConnector.updatedAt)
}

function cronRequest(): NextRequest {
  return new Request('https://sim.ai/api/knowledge/connectors/sync', {
    headers: { authorization: 'Bearer test-cron-secret' },
  }) as unknown as NextRequest
}

/** Runs one scheduler tick that reclaims the given stale connector ids. */
async function runTickRecovering(ids: string[]) {
  dbChainMockFns.returning.mockResolvedValueOnce(ids.map((id) => ({ id })))
  const response = await GET(cronRequest())
  expect(response.status).toBe(200)
}

/** The `.set()` payload of the nth `db.update()` chain in call order. */
function setPayloadForUpdate(index: number): Record<string, unknown> {
  return dbChainMockFns.set.mock.calls[index][0] as Record<string, unknown>
}

/** Fixed so the reclaim cutoff can be compared by value, not merely by type. */
const NOW = new Date('2026-08-20T12:00:00.000Z')
const EXPECTED_STALE_CUTOFF = new Date(NOW.getTime() - CONNECTOR_SYNC_STALE_LOCK_TTL_MS)

/** The `.where()` condition of the nth `db.update()` chain in call order. */
function whereForUpdate(index: number): unknown {
  return dbChainMockFns.where.mock.calls[index][0]
}

/**
 * Position of the update targeting a given table, resolved by table rather than
 * hardcoded: the tick runs several updates and a new one inserted between them
 * would otherwise silently re-point every later assertion at the wrong chain.
 */
function updateIndexFor(table: unknown): number {
  const index = dbChainMockFns.update.mock.calls.findIndex((call) => call[0] === table)
  expect(index).toBeGreaterThanOrEqual(0)
  return index
}

/** The sync-log sweep's `.where()` condition, whichever chain it ran as. */
function syncLogSweepWhere(): unknown {
  return whereForUpdate(updateIndexFor(schemaMock.knowledgeConnectorSyncLog))
}

beforeEach(() => {
  resetDbChainMock()
  mockVerifyCronAuth.mockReturnValue(null)
  mockDispatchSync.mockResolvedValue(undefined)
  mockResolveSystemBillingAttribution.mockResolvedValue({ workspaceId: 'ws-1' })
  mockResolveSystemOrganizationBillingAttribution.mockResolvedValue({
    workspaceId: null,
    organizationId: 'org-1',
  })
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('connector sync scheduler stale-lock reaper', () => {
  it('increments consecutiveFailures in the same statement that flips the lock', async () => {
    await runTickRecovering(['connector-1'])

    expect(dbChainMockFns.update.mock.calls[0][0]).toBe(schemaMock.knowledgeConnector)

    const payload = setPayloadForUpdate(0)
    expect(payload.consecutiveFailures).toBeDefined()
    expect(typeof payload.consecutiveFailures).not.toBe('number')

    const rendered = renderedSql(payload.consecutiveFailures)
    expect(rendered).toContain('COALESCE(')
    expect(rendered).toContain(', 0) + 1')
    expect(asFragment(payload.consecutiveFailures).values).toContain(
      schemaMock.knowledgeConnector.consecutiveFailures
    )
  })

  it('disables at the threshold and errors below it', async () => {
    await runTickRecovering(['connector-1'])

    const status = setPayloadForUpdate(0).status

    /**
     * Asserted whole rather than by its bookends: the comparison is the entire
     * point of this expression, and leaving it in an un-asserted middle let
     * `+ 2 >=`, `+ 1 >`, and an inverted `+ 1 <=` all pass. The last of those
     * disables a connector on its first hard kill.
     */
    expect(renderedSql(status)).toBe(
      "CASE WHEN COALESCE(?, 0) + 1 >= ? THEN 'disabled' ELSE 'error' END"
    )
    expect(asFragment(status).values[0]).toBe(schemaMock.knowledgeConnector.consecutiveFailures)
    expect(asFragment(status).values[1]).toBe(MAX_CONSECUTIVE_FAILURES)
  })

  it('derives nextSyncAt from the shared failure backoff ladder', async () => {
    await runTickRecovering(['connector-1'])

    const nextSyncAt = setPayloadForUpdate(0).nextSyncAt
    const rendered = renderedSql(nextSyncAt)

    expect(rendered).toBe(
      'CASE WHEN COALESCE(?, 0) + 1 >= ? THEN NULL ' +
        "ELSE now() + LEAST((COALESCE(?, 0) + 1) * ?, ?) * INTERVAL '1 minute' END"
    )

    const [threshold, step, cap] = numericBinds(nextSyncAt)
    expect(threshold).toBe(MAX_CONSECUTIVE_FAILURES)
    expect(step).toBe(CONNECTOR_FAILURE_BACKOFF_STEP_MINUTES)
    expect(cap).toBe(CONNECTOR_FAILURE_BACKOFF_CAP_MINUTES)

    /**
     * Pinned to literals, not recomputed from the binds. Comparing
     * `Math.min(failures * step, cap)` against `connectorFailureBackoffMinutes`
     * derived both sides from the same two constants, so it held for any values
     * AND any shape — swapping the SQL's `*` for `+` left every substring and
     * every bind untouched. The shape is pinned by the string assertion above;
     * these pin the magnitudes independently of both the SQL and the helper.
     */
    expect(step).toBe(30)
    expect(cap).toBe(1440)
  })

  it('applies the same minutes in SQL that the shared helper computes in JS', async () => {
    /**
     * The equivalence the ladder test above only appeared to establish. The SQL
     * encodes `LEAST((failures) * 30, 1440)`; these fix what the JS helper
     * returns for the same inputs, so the two cannot drift without one of the
     * two assertions failing.
     */
    expect(connectorFailureBackoffMinutes(1)).toBe(30)
    expect(connectorFailureBackoffMinutes(2)).toBe(60)
    expect(connectorFailureBackoffMinutes(3)).toBe(90)
    expect(connectorFailureBackoffMinutes(9)).toBe(270)
    // 48 * 30 is exactly the cap; either side of it must clamp, not overshoot.
    expect(connectorFailureBackoffMinutes(47)).toBe(1410)
    expect(connectorFailureBackoffMinutes(48)).toBe(1440)
    expect(connectorFailureBackoffMinutes(49)).toBe(1440)
    expect(connectorFailureBackoffMinutes(100)).toBe(1440)
  })

  it('releases the reclaimed run ownership token', async () => {
    await runTickRecovering(['connector-1'])

    /**
     * Without this the reclaimed run's token still matches its own terminal
     * write, so it can overwrite the verdict this reclaim just recorded.
     */
    expect(setPayloadForUpdate(0).syncLockToken).toBeNull()
  })

  it('does not stamp lastSyncAt when reclaiming a stale lock', async () => {
    await runTickRecovering(['connector-1'])

    expect(setPayloadForUpdate(0)).not.toHaveProperty('lastSyncAt')
  })

  it('closes orphaned sync-log rows still marked started', async () => {
    await runTickRecovering(['connector-1', 'connector-2'])

    const logUpdateIndex = updateIndexFor(schemaMock.knowledgeConnectorSyncLog)

    const payload = setPayloadForUpdate(logUpdateIndex)
    expect(payload.status).toBe('failed')
    expect(renderedSql(payload.completedAt)).toContain('now()')
    expect(payload.errorMessage).toBe('Sync timed out (stale lock recovered)')

    const where = syncLogSweepWhere()
    expect(
      hasMockCondition(
        where,
        (node: MockCondition) =>
          node.type === 'eq' &&
          node.left === schemaMock.knowledgeConnectorSyncLog.status &&
          node.right === 'started'
      )
    ).toBe(true)
    expect(
      hasMockCondition(
        where,
        (node: MockCondition) =>
          node.type === 'lte' && node.left === schemaMock.knowledgeConnectorSyncLog.startedAt
      )
    ).toBe(true)
  })

  /** The `NOT EXISTS` liveness fragment the sweep's WHERE carries. */
  function sweepLivenessFragment(): MockSqlFragment {
    const where = syncLogSweepWhere()
    const fragment = flattenMockConditions(where).find(
      (node: MockCondition) => typeof node.toSQL === 'function'
    )
    expect(fragment).toBeDefined()
    return fragment as unknown as MockSqlFragment
  }

  it('requires the held lock to be heartbeated, not merely held', async () => {
    await runTickRecovering(['connector-1'])

    /**
     * Without the freshness clause a run that died without being reclaimed — or
     * one on an archived or deleted connector, which the reclaim skips entirely
     * — keeps `status = 'syncing'` and its token forever, so its row is spared
     * forever.
     */
    const live = asFragment(sweepLivenessFragment().values[6])
    expect(live.toSQL().sql).toBe('? > ?')
    expectLeaseExpression(live.values[0])

    // Compared by value: `toBeDefined()` passed even for `new Date()`, which
    // spares nothing and closes rows started a second ago.
    expect((live.values[1] as { value: Date }).value).toEqual(EXPECTED_STALE_CUTOFF)
  })

  it('recovers connectors whose queued sync was never started', async () => {
    await runTickRecovering(['connector-1'])

    /** Located by its `status = 'pending'` predicate, not by position in the tick. */
    const pendingIndex = dbChainMockFns.update.mock.calls.findIndex((call, index) => {
      if (call[0] !== schemaMock.knowledgeConnector) return false
      return hasMockCondition(
        whereForUpdate(index),
        (node: MockCondition) =>
          node.type === 'eq' &&
          node.left === schemaMock.knowledgeConnector.status &&
          node.right === 'pending'
      )
    })
    expect(pendingIndex).toBeGreaterThanOrEqual(0)

    /**
     * Ages against the lease, not `updatedAt`: a pending connector is still
     * editable, and `updatedAt` moves on every unrelated write, so using it
     * would let a config edit defer the recovery indefinitely — the bug the
     * lease column was introduced to close for `syncing`.
     */
    const pendingCutoff = flattenMockConditions(whereForUpdate(pendingIndex)).find(
      (node: MockCondition) => typeof node.toSQL === 'function'
    ) as unknown as MockSqlFragment | undefined
    if (!pendingCutoff) throw new Error('pending recovery has no stale cutoff clause')
    expect(pendingCutoff.toSQL().sql).toBe('? <= ?')
    expectLeaseExpression(pendingCutoff.values[0])
    expect((pendingCutoff.values[1] as { value: Date }).value).toEqual(EXPECTED_STALE_CUTOFF)

    /** Re-enters the shared failure ladder rather than re-queueing every tick. */
    const payload = setPayloadForUpdate(pendingIndex)
    expect(renderedSql(payload.status)).toContain('disabled')
    expect(renderedSql(payload.consecutiveFailures)).toBe('COALESCE(?, 0) + 1')

    /**
     * Reports a lost hand-off, not a timeout: nothing ran, so the stale-lock
     * wording would describe a run that never existed.
     */
    expect(asFragment(payload.lastSyncError).values).toContain('Sync was queued but never started')
  })

  it('never scopes the sync-log sweep to a connector id', async () => {
    await runTickRecovering(['connector-1'])

    const where = syncLogSweepWhere()

    /**
     * Checks every position, not just `column`. `eq()` builds `{left, right}`
     * and only `inArray()` builds `{column}`, so a `column`-only assertion
     * silently permitted an `eq`-scoped sweep — the exact coupling this test
     * exists to forbid.
     */
    const connectorIdColumn = schemaMock.knowledgeConnectorSyncLog.connectorId
    expect(
      hasMockCondition(
        where,
        (node: MockCondition) =>
          node.column === connectorIdColumn ||
          node.left === connectorIdColumn ||
          node.right === connectorIdColumn
      )
    ).toBe(false)

    // And positively: the sweep is keyed on the row's own age.
    expect(
      hasMockCondition(
        where,
        (node: MockCondition) =>
          node.type === 'lte' && node.left === schemaMock.knowledgeConnectorSyncLog.startedAt
      )
    ).toBe(true)
  })
})

describe('connector sync scheduler reclaim predicate', () => {
  it('reclaims only connectors that are syncing and past the stale cutoff', async () => {
    await runTickRecovering(['connector-1'])

    const where = whereForUpdate(0)

    /**
     * Asserted against the CONNECTOR's own columns. While every mock column was
     * its bare name, `knowledgeConnector.status` and
     * `knowledgeConnectorSyncLog.status` were both `'status'`, so this passed
     * for a predicate guarding the wrong table entirely.
     */
    expect(
      hasMockCondition(
        where,
        (node: MockCondition) =>
          node.type === 'eq' &&
          node.left === schemaMock.knowledgeConnector.status &&
          node.right === 'syncing'
      )
    ).toBe(true)

    // Deleting this clause reclaims every syncing connector on every tick.
    const cutoff = flattenMockConditions(where).find(
      (node: MockCondition) => typeof node.toSQL === 'function'
    ) as unknown as MockSqlFragment | undefined
    if (!cutoff) throw new Error('syncing recovery has no stale cutoff clause')
    expect(cutoff.toSQL().sql).toBe('? <= ?')
    expectLeaseExpression(cutoff.values[0])
    expect((cutoff.values[1] as { value: Date }).value).toEqual(EXPECTED_STALE_CUTOFF)

    for (const column of [
      schemaMock.knowledgeConnector.archivedAt,
      schemaMock.knowledgeConnector.deletedAt,
    ]) {
      expect(
        hasMockCondition(
          where,
          (node: MockCondition) => node.type === 'isNull' && node.column === column
        )
      ).toBe(true)
    }
  })
})

describe('connector sync scheduler authentication and dispatch', () => {
  it('skips a connector missing resource billing context without failing the tick', async () => {
    queueTableRows(schemaMock.knowledgeConnector, [
      { id: 'due-1', workspaceId: null },
      { id: 'due-2', workspaceId: 'ws-2' },
    ])

    const response = await GET(cronRequest())

    expect(response.status).toBe(200)
    expect(mockDispatchSync).toHaveBeenCalledTimes(1)
    expect(mockDispatchSync).toHaveBeenCalledWith('due-2', expect.anything())
  })

  it('dispatches org sources with their canonical organization payer', async () => {
    const nextSyncAt = new Date('2026-09-01T00:00:00Z')
    queueTableRows(schemaMock.knowledgeConnector, [
      { id: 'org-source', workspaceId: null, organizationId: 'org-1', nextSyncAt },
    ])
    await GET(cronRequest())
    expect(dbChainMockFns.select).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: schemaMock.knowledgeBase.workspaceId,
        organizationId: schemaMock.knowledgeBase.organizationId,
      })
    )
    expect(mockResolveSystemBillingAttribution).not.toHaveBeenCalled()
    expect(mockResolveSystemOrganizationBillingAttribution).toHaveBeenCalledExactlyOnceWith('org-1')
    expect(mockDispatchSync).toHaveBeenCalledExactlyOnceWith('org-source', {
      billingAttribution: { workspaceId: null, organizationId: 'org-1' },
      expectedNextSyncAt: nextSyncAt,
      requestId: expect.any(String),
      requireRunnable: true,
    })
  })

  it('does not infer a payer for ambiguous ownership or failed org billing', async () => {
    queueTableRows(schemaMock.knowledgeConnector, [
      { id: 'ambiguous', workspaceId: 'ws-1', organizationId: 'org-1' },
      { id: 'org-source', workspaceId: null, organizationId: 'org-1' },
    ])
    mockResolveSystemOrganizationBillingAttribution.mockRejectedValue(
      new Error('Owner unavailable')
    )
    await GET(cronRequest())
    expect(mockResolveSystemBillingAttribution).not.toHaveBeenCalled()
    expect(mockResolveSystemOrganizationBillingAttribution).toHaveBeenCalledExactlyOnceWith('org-1')
    expect(mockDispatchSync).not.toHaveBeenCalled()
  })
})
