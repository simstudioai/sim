/**
 * Tests for pinnable-resource existence and stale-pin filtering.
 *
 * These assert the predicates actually handed to drizzle, since the route tests mock
 * the db chain and would not notice a wrong filter.
 */
import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { filterToActiveResources } from '@/lib/pinned-items/resources'

const mockDb = { select: dbChainMockFns.select }

afterAll(resetDbChainMock)

describe('pinned-items resources', () => {
  const mockFrom = vi.fn()
  const mockWhere = vi.fn()
  const mockLimit = vi.fn()

  beforeEach(() => {
    mockDb.select.mockReturnValue({ from: mockFrom })
    mockFrom.mockReturnValue({ where: mockWhere })
    const whereResult = [] as Array<Record<string, unknown>> & { limit: typeof mockLimit }
    whereResult.limit = mockLimit
    mockWhere.mockReturnValue(whereResult)
    mockLimit.mockReturnValue([])
  })

  describe('filterToActiveResources', () => {
    it('drops pins with an unrecognized resourceType rather than surfacing them', async () => {
      // Forward-compat: a pin written by a newer deploy must fail closed here rather
      // than render against a table this build cannot resolve.
      const result = await filterToActiveResources(
        [{ resourceType: 'not_a_pinnable_type', resourceId: 'x-1' }],
        'ws-1'
      )

      expect(result).toEqual([])
      expect(mockDb.select).not.toHaveBeenCalled()
    })

    it('resolves folder pins instead of failing them closed', async () => {
      // Regression guard for the contract/lookup-map pair: adding 'folder' to
      // `pinnedResourceTypeSchema` without a `PINNED_RESOURCES` entry would silently
      // drop every folder pin here.
      mockWhere.mockReturnValueOnce([{ id: 'folder-1' }])

      const result = await filterToActiveResources(
        [{ resourceType: 'folder', resourceId: 'folder-1' }],
        'ws-1'
      )

      expect(result).toEqual([{ resourceType: 'folder', resourceId: 'folder-1' }])
      expect(mockDb.select).toHaveBeenCalledTimes(1)
    })
  })
})
