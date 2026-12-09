import { fileUtilsMock, fileUtilsMockFns } from '@sim/testing/mocks/file-utils.mock'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  uploadGraph: vi.fn(),
}))

vi.mock('@/lib/internal/sharepoint/client', () => {
  class SharePointGraphError extends Error {
    constructor(
      message: string,
      readonly status: number
    ) {
      super(message)
    }
  }
  class SharePointClient {
    static errorMessage(result: { data?: { error?: { message?: string } } }, fallback: string) {
      return result.data?.error?.message || fallback
    }

    upload = mocks.uploadGraph
  }
  return { SharePointClient, SharePointGraphError }
})

vi.mock('@/lib/uploads/utils/file', () => fileUtilsMock)

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

import { executeSharePointUploadFile } from '@/lib/internal/sharepoint/operations'

const { mockAssertToolFileAccess } = filesAuthorizationMockFns
const { mockDownloadServableFileFromStorage } = fileUtilsServerMockFns
const { mockProcessFilesToUserFiles } = fileUtilsMockFns

const userFile = {
  key: 'workspace/file.pdf',
  name: 'file.pdf',
  size: 4,
  type: 'application/pdf',
}

describe('SharePoint operations', () => {
  beforeEach(() => {
    mockProcessFilesToUserFiles.mockReturnValue([userFile])
    mockAssertToolFileAccess.mockResolvedValue(null)
    mockDownloadServableFileFromStorage.mockResolvedValue({
      buffer: Buffer.from('file'),
      contentType: 'application/pdf',
    })
    mocks.uploadGraph.mockResolvedValue({
      ok: true,
      status: 201,
      data: {
        id: 'item-1',
        name: 'file.pdf',
        webUrl: 'https://example.com/file.pdf',
        size: 4,
      },
    })
  })

  it('does not materialize a file when its provenance check fails', async () => {
    mockAssertToolFileAccess.mockResolvedValue(
      Response.json({ success: false, error: 'File not found' }, { status: 404 })
    )
    const response = await executeSharePointUploadFile(
      { accessToken: 'token', siteId: 'root', files: [userFile] },
      { userId: 'user-1', requestId: 'request-1' }
    )

    expect(response.status).toBe(404)
    expect(mockDownloadServableFileFromStorage).not.toHaveBeenCalled()
    expect(mocks.uploadGraph).not.toHaveBeenCalled()
  })

  it('refuses a folder path that climbs out of the drive root', async () => {
    const response = await executeSharePointUploadFile(
      {
        accessToken: 'token',
        siteId: 'contoso.sharepoint.com,guid-1,guid-2',
        folderPath: '/Reports/../../../../me/drive/root',
        files: [userFile],
      },
      { userId: 'user-1', requestId: 'request-1' }
    )

    expect(response.status).toBe(400)
    expect(mocks.uploadGraph).not.toHaveBeenCalled()
  })
})
