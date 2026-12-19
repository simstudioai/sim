import { resetDbChainMock } from '@sim/testing'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoistedMocks = vi.hoisted(() => ({
  reconcileBatch: vi.fn(),
}))

vi.mock('@/ee/scim/lib/projection/reconcile-user', () => ({
  PROJECTION_BATCH_SIZE: 25,
  reconcileUsersProjectionWithin: hoistedMocks.reconcileBatch,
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

  describe('a removed directory user it could not withdraw', () => {
    const logger = getMockLogger('ScimDeferredProjection')
    const STILL_HOLDS = 'A directory user removed from a mapped group still holds its access'

    async function runFailing(pass: number, failedOnLockWait: boolean) {
      hoistedMocks.reconcileBatch.mockResolvedValue({
        projected: 0,
        failed: 'su-0',
        failedOnLockWait,
      })
      logger.warn.mockClear()
      logger.error.mockClear()
      await expect(
        handler(
          {
            connectionId: 'conn-1',
            organizationId: 'org-1',
            scimUserIds: ['su-0'],
            losing: 1,
            pass,
          },
          context()
        )
      ).rejects.toThrow('failed for 1 directory users')
    }

    it('warns when busy locks held it on the first pass, which the retry covers', async () => {
      await runFailing(0, true)

      expect(logger.warn).toHaveBeenCalledWith(STILL_HOLDS, expect.anything())
      expect(logger.error).not.toHaveBeenCalledWith(STILL_HOLDS, expect.anything())
    })

    it('reports an error when busy locks still hold it on a retry', async () => {
      await runFailing(1, true)

      expect(logger.error).toHaveBeenCalledWith(STILL_HOLDS, expect.anything())
    })

    it('reports an error when it failed for any other reason', async () => {
      await runFailing(0, false)

      expect(logger.error).toHaveBeenCalledWith(STILL_HOLDS, expect.anything())
    })
  })
})
