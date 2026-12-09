import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { beforeEach, describe, expect, it } from 'vitest'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

describe('resolveActiveWorkspaceApplicationContext', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('conceals an inactive or absent workspace as not found', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([])

    await expect(resolveActiveWorkspaceApplicationContext('workspace-1')).rejects.toMatchObject({
      code: 'not_found',
      message: 'Workspace not found',
    })
  })
})
