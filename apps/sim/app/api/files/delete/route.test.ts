import {
  authMockFns,
  hybridAuthMockFns,
  storageServiceMock,
  storageServiceMockFns,
} from '@sim/testing'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import { uploadsMock, uploadsMockFns } from '@sim/testing/mocks/uploads.mock'
import {
  uploadsMetadataMock,
  uploadsMetadataMockFns,
} from '@sim/testing/mocks/uploads-metadata.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDeleteByKey } = vi.hoisted(() => ({ mockDeleteByKey: vi.fn() }))

vi.mock('@sim/utils/id', () => idMock)

vi.mock('@/lib/workspace-files/application/delete-workspace-file', () => ({
  deleteWorkspaceFileByKeyOperation: { execute: mockDeleteByKey },
}))

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

vi.mock('@/lib/uploads', () => uploadsMock)

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)

vi.mock('fs/promises', () => ({
  unlink: vi.fn().mockResolvedValue(undefined),
  access: vi.fn().mockResolvedValue(undefined),
  stat: vi.fn().mockResolvedValue({ isFile: () => true }),
}))

import { createMockRequest, createRouteContext } from '@sim/testing'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { POST } from '@/app/api/files/delete/route'

idMockFns.mockGenerateId.mockReturnValue('test-uuid')
idMockFns.mockGenerateShortId.mockReturnValue('mock-short-id')
uploadsMetadataMockFns.mockDeleteFileMetadata.mockResolvedValue(undefined)

describe('File Delete API Route', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn().mockReturnValue('mock-uuid-1234-5678'),
    })

    authMockFns.mockGetSession.mockResolvedValue({ user: { id: 'test-user-id' } })
    hybridAuthMockFns.mockCheckSessionOrInternalAuth.mockResolvedValue({
      success: true,
      userId: 'test-user-id',
      error: undefined,
    })
    filesAuthorizationMockFns.mockVerifyFileAccess.mockResolvedValue(true)
    storageServiceMockFns.mockDeleteFile.mockResolvedValue(undefined)
    storageServiceMockFns.mockHasCloudStorage.mockReturnValue(true)
    uploadsMockFns.mockIsUsingCloudStorage.mockReturnValue(true)
  })

  it('rejects a client context that disagrees with the key prefix', async () => {
    const req = createMockRequest('POST', {
      filePath: '/api/files/serve/s3/workspace/victim-ws/1234-report.pdf',
      context: 'og-images',
    })

    const response = await POST(req)
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data).toHaveProperty('error', 'InvalidRequestError')
    expect(filesAuthorizationMockFns.mockVerifyFileAccess).not.toHaveBeenCalled()
    expect(storageServiceMockFns.mockDeleteFile).not.toHaveBeenCalled()
  })
  it('answers not found for a dot-segment key without checking access or deleting', async () => {
    const req = createMockRequest('POST', {
      filePath: '/api/files/serve/og-images/..%2Fworkspace%2Fvictim-ws%2F1234-report.pdf',
    })

    const response = await POST(req, createRouteContext({}))

    expect(response.status).toBe(404)
    expect(filesAuthorizationMockFns.mockVerifyFileAccess).not.toHaveBeenCalled()
    expect(storageServiceMockFns.mockDeleteFile).not.toHaveBeenCalled()
  })

  describe('a workspace file named by its storage key', () => {
    const key = 'workspace/ws-1/1234-report.pdf'
    const remove = () =>
      POST(
        createMockRequest('POST', { filePath: `/api/files/serve/s3/${key}` }),
        createRouteContext({})
      )

    beforeEach(() => {
      authMockFns.mockGetSession.mockResolvedValue({
        user: { id: 'test-user-id' },
        session: { id: 'session-1' },
      })
      mockDeleteByKey.mockReset()
    })

    it('hands a Files module file to the file delete use case instead of deleting its bytes', async () => {
      uploadsMetadataMockFns.mockResolveStoredFileOwner.mockResolvedValueOnce({
        context: 'workspace',
        workspaceId: 'ws-1',
      })
      mockDeleteByKey.mockResolvedValueOnce({ id: 'file-1', workspaceId: 'ws-1', deleted: true })

      const response = await remove()

      expect(response.status).toBe(200)
      expect(mockDeleteByKey.mock.calls[0][0]).toMatchObject({
        principal: { kind: 'session', userId: 'test-user-id' },
        input: { key },
      })
      expect(storageServiceMockFns.mockDeleteFile).not.toHaveBeenCalled()
      expect(uploadsMetadataMockFns.mockDeleteFileMetadata).not.toHaveBeenCalled()
    })

    it('deletes nothing when the file delete use case refuses the caller', async () => {
      uploadsMetadataMockFns.mockResolveStoredFileOwner.mockResolvedValueOnce({
        context: 'workspace',
        workspaceId: 'ws-1',
      })
      mockDeleteByKey.mockRejectedValueOnce(
        new OrchestrationError('forbidden', 'Files are turned off for this workspace')
      )

      const response = await remove()

      expect(response.status).toBe(403)
      expect(storageServiceMockFns.mockDeleteFile).not.toHaveBeenCalled()
      expect(uploadsMetadataMockFns.mockDeleteFileMetadata).not.toHaveBeenCalled()
    })

    it('still deletes a chat attachment stored under a workspace key', async () => {
      uploadsMetadataMockFns.mockResolveStoredFileOwner.mockResolvedValueOnce({
        context: 'mothership',
        workspaceId: 'ws-1',
      })

      const response = await remove()

      expect(response.status).toBe(200)
      expect(mockDeleteByKey).not.toHaveBeenCalled()
      expect(storageServiceMockFns.mockDeleteFile).toHaveBeenCalledWith({
        key,
        context: 'workspace',
      })
    })
  })
})
