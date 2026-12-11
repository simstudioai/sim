import { Readable } from 'node:stream'
import { fileUtilsMock, fileUtilsMockFns } from '@sim/testing/mocks/file-utils.mock'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'

const mocks = vi.hoisted(() => ({
  uploadGraph: vi.fn(),
  getMetadata: vi.fn(),
  download: vi.fn(),
  createUploadSession: vi.fn(),
  uploadFragment: vi.fn(),
  cancelUploadSession: vi.fn(),
}))

vi.mock('@/lib/internal/sharepoint/client', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/internal/sharepoint/client')>()
  class SharePointClient {
    static errorMessage = actual.SharePointClient.errorMessage

    upload = mocks.uploadGraph
    getMetadata = mocks.getMetadata
    download = mocks.download
    createUploadSession = mocks.createUploadSession
    uploadFragment = mocks.uploadFragment
    cancelUploadSession = mocks.cancelUploadSession
  }
  return { ...actual, SharePointClient }
})

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

vi.mock('@/lib/uploads/utils/file', () => fileUtilsMock)

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

import {
  MAX_SHAREPOINT_DOWNLOAD_BYTES,
  UPLOAD_SESSION_FRAGMENT_BYTES,
} from '@/lib/internal/sharepoint/client'
import {
  executeSharePointDownloadFile,
  executeSharePointUploadFile,
} from '@/lib/internal/sharepoint/operations'

const { mockAssertToolFileAccess } = filesAuthorizationMockFns
const { mockDownloadServableFileFromStorage } = fileUtilsServerMockFns
const { mockProcessFilesToUserFiles } = fileUtilsMockFns
const { mockDownloadFileStream, mockHeadObject } = storageServiceMockFns

const MiB = 1024 * 1024
/** Graph's rule for every fragment of a split upload except the last. */
const FRAGMENT_MULTIPLE = 320 * 1024
const GRAPH_MAX_REQUEST_BYTES = 60 * MiB

/** A stored file delivered in uneven chunks, as object storage streams it. */
function storedStream(totalBytes: number, chunkBytes = 3 * MiB + 17): Readable {
  const chunks: Buffer[] = []
  for (let offset = 0; offset < totalBytes; offset += chunkBytes) {
    chunks.push(Buffer.alloc(Math.min(chunkBytes, totalBytes - offset), offset % 251))
  }
  return Readable.from(chunks)
}

/** Treats the buffered read as over the simple-upload ceiling, which routes to a session. */
function bufferedReadOverflows() {
  mockDownloadServableFileFromStorage.mockRejectedValue(
    new PayloadSizeLimitError({ label: 'storage file download', maxBytes: 250 * MiB })
  )
}

const uploaded = { id: 'item-1', name: 'file.pdf', webUrl: 'https://example.com/file.pdf' }

const userFile = {
  id: 'file-1',
  url: '/api/files/serve/workspace/file.pdf',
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

  describe('large files through an upload session', () => {
    beforeEach(() => {
      bufferedReadOverflows()
      mocks.createUploadSession.mockResolvedValue('https://contoso.sharepoint.com/upload?s=1')
      mocks.uploadFragment.mockImplementation(
        async (_url: string, fragment: Buffer, start: number, total: number) =>
          start + fragment.length === total
            ? { ok: true, status: 201, data: uploaded }
            : { ok: true, status: 202, data: {} }
      )
    })

    it('streams a file over the simple-upload limit as contiguous Graph-valid ranges', async () => {
      const totalBytes = 2 * UPLOAD_SESSION_FRAGMENT_BYTES + 5 * MiB + 3
      mockHeadObject.mockResolvedValue({ size: totalBytes })
      mockDownloadFileStream.mockResolvedValue(storedStream(totalBytes))

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', folderPath: '/Reports', files: [userFile] },
        { userId: 'user-1', requestId: 'request-1' }
      )

      const body = await response.json()
      expect(body.success).toBe(true)
      expect(body.output.uploadedFiles).toEqual([expect.objectContaining({ id: 'item-1' })])
      expect(mocks.createUploadSession).toHaveBeenCalledWith(
        'https://graph.microsoft.com/v1.0/sites/root/drive/root:/Reports/file.pdf:/createUploadSession'
      )
      const calls = mocks.uploadFragment.mock.calls as [string, Buffer, number, number][]
      let expectedStart = 0
      calls.forEach(([, fragment, start, total], index) => {
        expect(start).toBe(expectedStart)
        expect(total).toBe(totalBytes)
        expect(fragment.length).toBeLessThan(GRAPH_MAX_REQUEST_BYTES)
        if (index < calls.length - 1) expect(fragment.length % FRAGMENT_MULTIPLE).toBe(0)
        expectedStart += fragment.length
      })
      expect(expectedStart).toBe(totalBytes)
      expect(mocks.uploadGraph).not.toHaveBeenCalled()
      expect(mocks.cancelUploadSession).not.toHaveBeenCalled()
    })

    it.each([
      ['grew', UPLOAD_SESSION_FRAGMENT_BYTES + MiB, 1],
      ['grew at a fragment boundary', 2 * UPLOAD_SESSION_FRAGMENT_BYTES, 1],
      ['shrank', UPLOAD_SESSION_FRAGMENT_BYTES + MiB, -1],
    ])(
      'cancels the session when the stored file %s during the upload',
      async (_, declared, delta) => {
        mockHeadObject.mockResolvedValue({ size: declared })
        mockDownloadFileStream.mockResolvedValue(storedStream(declared + delta))

        const response = await executeSharePointUploadFile(
          { accessToken: 'token', siteId: 'root', files: [userFile] },
          { userId: 'user-1', requestId: 'request-1' }
        )

        const body = await response.json()
        expect(body.success).toBe(false)
        expect(body.output.errors).toEqual([
          expect.objectContaining({ error: 'File changed size while it was being uploaded' }),
        ])
        for (const [, fragment, start] of mocks.uploadFragment.mock.calls as [
          string,
          Buffer,
          number,
        ][]) {
          // Neither the range that would commit the file nor an incomplete final range is sent.
          expect(start + fragment.length).toBeLessThan(declared)
        }
        expect(mocks.cancelUploadSession).toHaveBeenCalledWith(
          'https://contoso.sharepoint.com/upload?s=1'
        )
      }
    )

    it('cancels the session when the stored file cannot be opened', async () => {
      mockHeadObject.mockResolvedValue({ size: UPLOAD_SESSION_FRAGMENT_BYTES + MiB })
      mockDownloadFileStream.mockRejectedValue(new Error('storage unavailable'))

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', files: [userFile] },
        { userId: 'user-1', requestId: 'request-1' }
      )

      const body = await response.json()
      expect(body.output.errors).toEqual([
        expect.objectContaining({ error: 'storage unavailable' }),
      ])
      expect(mocks.cancelUploadSession).toHaveBeenCalledWith(
        'https://contoso.sharepoint.com/upload?s=1'
      )
    })

    it('stops and cancels the session when Graph rejects a fragment', async () => {
      const totalBytes = 3 * UPLOAD_SESSION_FRAGMENT_BYTES
      mockHeadObject.mockResolvedValue({ size: totalBytes })
      mockDownloadFileStream.mockResolvedValue(storedStream(totalBytes))
      mocks.uploadFragment.mockResolvedValueOnce({
        ok: false,
        status: 507,
        data: { error: { message: 'Insufficient storage' } },
      })

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', files: [userFile] },
        { userId: 'user-1', requestId: 'request-1' }
      )

      const body = await response.json()
      expect(body.output.errors).toEqual([
        { name: 'file.pdf', status: 507, error: 'Insufficient storage' },
      ])
      expect(mocks.uploadFragment).toHaveBeenCalledTimes(1)
      expect(mocks.cancelUploadSession).toHaveBeenCalledTimes(1)
    })

    it('does not stream a page whose bytes are rendered in memory', async () => {
      const page = {
        id: 'page-1',
        url: '/api/files/serve/workspace/page',
        key: 'workspace/page',
        name: 'page',
        size: 300 * MiB,
        type: 'text/x-sim-page',
      }
      mockProcessFilesToUserFiles.mockReturnValue([page])

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', files: [page] },
        { userId: 'user-1', requestId: 'request-1' }
      )

      const body = await response.json()
      expect(body.output.skippedCount).toBe(1)
      expect(mocks.createUploadSession).not.toHaveBeenCalled()
    })
  })

  it('refuses a download over the buffered limit before reading any bytes', async () => {
    mocks.getMetadata.mockResolvedValue({
      name: 'video.mp4',
      size: MAX_SHAREPOINT_DOWNLOAD_BYTES + 1,
      file: { mimeType: 'video/mp4' },
    })

    const result = await executeSharePointDownloadFile(
      { accessToken: 'token', driveId: 'drive-1', itemId: 'item-1' },
      { userId: 'user-1', requestId: 'request-1' }
    )

    expect(result).toBeInstanceOf(Response)
    expect((result as Response).status).toBe(413)
    expect(mocks.download).not.toHaveBeenCalled()
  })
})
