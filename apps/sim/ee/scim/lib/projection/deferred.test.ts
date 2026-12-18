import { scimConnection } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock } from '@sim/testing'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoistedMocks = vi.hoisted(() => ({
  reconcileBatch: vi.fn(),
  isEntitled: vi.fn(),
}))

vi.mock('@/ee/scim/lib/projection/reconcile-user', () => ({
  PROJECTION_BATCH_SIZE: 25,
  reconcileUsersProjectionWithin: hoistedMocks.reconcileBatch,
}))
vi.mock('@/ee/scim/lib/entitlement', () => ({
  isScimEntitledForOrganization: hoistedMocks.isEntitled,
}))

import type { OutboxEventContext } from '@/lib/core/outbox/service'
import { scimProjectionOutboxHandlers } from '@/ee/scim/lib/projection/deferred'
import { SCIM_DEFERRED_PROJECTION_EVENT } from '@/ee/scim/lib/projection/events'

const handler = scimProjectionOutboxHandlers[SCIM_DEFERRED_PROJECTION_EVENT]

function context(): OutboxEventContext {
  return {
    eventId: 'event-1',
    eventType: SCIM_DEFERRED_PROJECTION_EVENT,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: vi.fn(async () => {}),
  }
}

afterAll(resetDbChainMock)

describe('the deferred projection worker', () => {
  beforeEach(() => {
    resetDbChainMock()
    vi.useFakeTimers()
    queueTableRows(scimConnection, [{ status: 'active' }])
    hoistedMocks.isEntitled.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('spends an attempt on a run that moved nobody, so a failure that blocks everyone dead-letters', async () => {
    /** Every batch outlasts the run's whole budget and then fails, as under a lock pile-up. */
    hoistedMocks.reconcileBatch.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 200_000)
      throw new Error('canceling statement due to lock timeout')
    })

    await expect(
      handler(
        {
          connectionId: 'conn-1',
          organizationId: 'org-1',
          scimUserIds: Array.from({ length: 30 }, (_, index) => `su-${index}`),
          losing: 0,
        },
        context()
      )
    ).rejects.toThrow('made no progress')
  })
})
