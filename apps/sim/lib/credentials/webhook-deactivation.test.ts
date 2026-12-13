import { dbChainMockFns, drizzleOrmMock, resetDbChainMock, schemaMock } from '@sim/testing'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { deleteConnectionCredential } from '@/lib/credentials/deletion'

describe('deleteConnectionCredential', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  afterAll(() => {
    resetDbChainMock()
  })

  it('deletes exactly one credential within its canonical workspace scope', async () => {
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'credential-1' }])

    const deleted = await deleteConnectionCredential({
      credentialId: 'credential-1',
      workspaceId: 'workspace-1',
      reason: 'user_delete',
    })

    expect(deleted).toBe(true)
    expect(dbChainMockFns.delete).toHaveBeenCalledWith(schemaMock.credential)
    expect(drizzleOrmMock.eq).toHaveBeenCalledWith(schemaMock.credential.id, 'credential-1')
    expect(drizzleOrmMock.eq).toHaveBeenCalledWith(schemaMock.credential.workspaceId, 'workspace-1')
  })
})
