import { createMockRequest, resetEnvFlagsMock } from '@sim/testing'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { dbChainMockFns } from '@sim/testing/mocks/database.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDispatch } = vi.hoisted(() => ({
  mockDispatch: vi.fn(),
}))

vi.mock('@/lib/auth/internal', () => authInternalMock)
vi.mock('@/lib/knowledge/connectors/directory-queue', () => ({
  dispatchDirectorySync: mockDispatch,
}))

import { GET } from '@/app/api/knowledge/connectors/directory-sync/route'

const { mockVerifyCronAuth } = authInternalMockFns
mockVerifyCronAuth.mockImplementation(() => null)

const mockClaim = dbChainMockFns.returning
const mockConnectorRows = dbChainMockFns.limit

function connector(overrides: Record<string, unknown> = {}) {
  return { id: 'connector-1', nextDirectorySyncAt: new Date(0), ...overrides }
}

async function run() {
  const response = await GET(createMockRequest('GET'))
  return response.json()
}

describe('connector directory sync scheduler', () => {
  beforeEach(() => {
    resetEnvFlagsMock()
    mockVerifyCronAuth.mockReturnValue(null)
    mockDispatch.mockResolvedValue(undefined)
    mockClaim.mockResolvedValue([{ id: 'connector-1' }])
  })

  it('contains a dispatch failure to the connector that caused it', async () => {
    mockConnectorRows.mockResolvedValue([connector(), connector({ id: 'connector-2' })])
    mockDispatch.mockRejectedValueOnce(new Error('queue unreachable'))

    await expect(run()).resolves.toMatchObject({ dispatched: 1, failed: 1 })
  })

  it('does not enqueue a connector another scheduler claimed or paused', async () => {
    mockConnectorRows.mockResolvedValue([connector()])
    mockClaim.mockResolvedValueOnce([])
    await expect(run()).resolves.toMatchObject({ considered: 1, dispatched: 0, failed: 0 })
    expect(mockDispatch).not.toHaveBeenCalled()
  })
})
