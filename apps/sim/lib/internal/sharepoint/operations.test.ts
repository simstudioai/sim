import { Readable } from 'node:stream'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import { fileUtilsMock, fileUtilsMockFns } from '@sim/testing/mocks/file-utils.mock'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'

const mocks = vi.hoisted(() => ({
  uploadGraph: vi.fn(),
  getMetadata: vi.fn(),
  download: vi.fn(),
  createUploadSession: vi.fn(),
}))

vi.mock('@/lib/internal/sharepoint/client', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/internal/sharepoint/client')>()
  class SharePointClient {
    static errorMessage = actual.SharePointClient.errorMessage

    upload = mocks.uploadGraph
    getMetadata = mocks.getMetadata
    download = mocks.download
    createUploadSession = mocks.createUploadSession
  }
  return { ...actual, SharePointClient }
})

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

vi.mock('@/lib/uploads/utils/file', () => fileUtilsMock)

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

import { DRIVE_UPLOAD_FRAGMENT_BYTES } from '@/lib/internal/microsoft-graph/upload-session'
import { MAX_SHAREPOINT_DOWNLOAD_BYTES } from '@/lib/internal/sharepoint/client'
import {
  executeSharePointDownloadFile,
  executeSharePointUploadFile,
} from '@/lib/internal/sharepoint/operations'

const { mockAssertToolFileAccess } = filesAuthorizationMockFns
const { mockDownloadServableFileFromStorage } = fileUtilsServerMockFns
const { mockProcessFilesToUserFiles } = fileUtilsMockFns
const { mockDownloadFileStream, mockHeadObject } = storageServiceMockFns

const { mockSecureFetchWithPinnedIP, mockValidateUrlWithDNS } = inputValidationMockFns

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

/** Every byte range sent to the upload session, in order. */
function sentRanges() {
  return mockSecureFetchWithPinnedIP.mock.calls
    .filter(([, , init]) => init.method === 'PUT')
    .map(([, , { headers, body }]) => {
      const [, start, total] = /^bytes (\d+)-\d+\/(\d+)$/.exec(headers['Content-Range']) ?? []
      return { start: Number(start), total: Number(total), length: body.length as number }
    })
}

const cancelledSessions = () =>
  mockSecureFetchWithPinnedIP.mock.calls
    .filter(([, , init]) => init.method === 'DELETE')
    .map(([url]) => url)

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
      {
        userId: 'user-1',
        workspaceId: 'workspace-1',
        fileReader: () => null,
        requestId: 'request-1',
      }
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
      {
        userId: 'user-1',
        workspaceId: 'workspace-1',
        fileReader: () => null,
        requestId: 'request-1',
      }
    )

    expect(response.status).toBe(400)
    expect(mocks.uploadGraph).not.toHaveBeenCalled()
  })

  describe('large files through an upload session', () => {
    beforeEach(() => {
      bufferedReadOverflows()
      mocks.createUploadSession.mockResolvedValue('https://contoso.sharepoint.com/upload?s=1')
      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '203.0.113.1' })
      mockSecureFetchWithPinnedIP.mockImplementation(async (_url, _ip, { method, headers }) => {
        if (method === 'DELETE') return new Response(null, { status: 204 })
        const [, end, total] = /-(\d+)\/(\d+)$/.exec(headers['Content-Range']) ?? []
        return Number(end) === Number(total) - 1
          ? Response.json(uploaded, { status: 201 })
          : Response.json({}, { status: 202 })
      })
    })

    it('streams a file over the simple-upload limit as contiguous Graph-valid ranges', async () => {
      const totalBytes = 2 * DRIVE_UPLOAD_FRAGMENT_BYTES + 5 * MiB + 3
      mockHeadObject.mockResolvedValue({ size: totalBytes })
      mockDownloadFileStream.mockResolvedValue(storedStream(totalBytes))

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', folderPath: '/Reports', files: [userFile] },
        {
          userId: 'user-1',
          workspaceId: 'workspace-1',
          fileReader: () => null,
          requestId: 'request-1',
        }
      )

      const body = await response.json()
      expect(body.success).toBe(true)
      expect(body.output.uploadedFiles).toEqual([expect.objectContaining({ id: 'item-1' })])
      expect(mocks.createUploadSession).toHaveBeenCalledWith(
        'https://graph.microsoft.com/v1.0/sites/root/drive/root:/Reports/file.pdf:/createUploadSession'
      )
      const ranges = sentRanges()
      let expectedStart = 0
      ranges.forEach(({ start, total, length }, index) => {
        expect(start).toBe(expectedStart)
        expect(total).toBe(totalBytes)
        expect(length).toBeLessThan(GRAPH_MAX_REQUEST_BYTES)
        if (index < ranges.length - 1) expect(length % FRAGMENT_MULTIPLE).toBe(0)
        expectedStart += length
      })
      expect(expectedStart).toBe(totalBytes)
      expect(mocks.uploadGraph).not.toHaveBeenCalled()
      expect(cancelledSessions()).toEqual([])
    })

    it.each([
      ['grew', DRIVE_UPLOAD_FRAGMENT_BYTES + MiB, 1],
      ['grew at a fragment boundary', 2 * DRIVE_UPLOAD_FRAGMENT_BYTES, 1],
      ['shrank', DRIVE_UPLOAD_FRAGMENT_BYTES + MiB, -1],
    ])(
      'cancels the session when the stored file %s during the upload',
      async (_, declared, delta) => {
        mockHeadObject.mockResolvedValue({ size: declared })
        mockDownloadFileStream.mockResolvedValue(storedStream(declared + delta))

        const response = await executeSharePointUploadFile(
          { accessToken: 'token', siteId: 'root', files: [userFile] },
          {
            userId: 'user-1',
            workspaceId: 'workspace-1',
            fileReader: () => null,
            requestId: 'request-1',
          }
        )

        const body = await response.json()
        expect(body.success).toBe(false)
        expect(body.output.errors).toEqual([
          expect.objectContaining({ error: 'File changed size while it was being uploaded' }),
        ])
        for (const { start, length } of sentRanges()) {
          // Neither the range that would commit the file nor an incomplete final range is sent.
          expect(start + length).toBeLessThan(declared)
          expect(length % FRAGMENT_MULTIPLE).toBe(0)
        }
        expect(cancelledSessions()).toEqual(['https://contoso.sharepoint.com/upload?s=1'])
      }
    )

    it('cancels the session when the stored file cannot be opened', async () => {
      mockHeadObject.mockResolvedValue({ size: DRIVE_UPLOAD_FRAGMENT_BYTES + MiB })
      mockDownloadFileStream.mockRejectedValue(new Error('storage unavailable'))

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', files: [userFile] },
        {
          userId: 'user-1',
          workspaceId: 'workspace-1',
          fileReader: () => null,
          requestId: 'request-1',
        }
      )

      const body = await response.json()
      expect(body.output.errors).toEqual([
        expect.objectContaining({ error: 'storage unavailable' }),
      ])
      expect(cancelledSessions()).toEqual(['https://contoso.sharepoint.com/upload?s=1'])
    })

    it('stops and cancels the session when Graph rejects a fragment', async () => {
      const totalBytes = 3 * DRIVE_UPLOAD_FRAGMENT_BYTES
      mockHeadObject.mockResolvedValue({ size: totalBytes })
      mockDownloadFileStream.mockResolvedValue(storedStream(totalBytes))
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        Response.json({ error: { message: 'Insufficient storage' } }, { status: 507 })
      )

      const response = await executeSharePointUploadFile(
        { accessToken: 'token', siteId: 'root', files: [userFile] },
        {
          userId: 'user-1',
          workspaceId: 'workspace-1',
          fileReader: () => null,
          requestId: 'request-1',
        }
      )

      const body = await response.json()
      expect(body.output.errors).toEqual([
        { name: 'file.pdf', status: 507, error: 'Insufficient storage' },
      ])
      expect(sentRanges()).toHaveLength(1)
      expect(cancelledSessions()).toHaveLength(1)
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
        {
          userId: 'user-1',
          workspaceId: 'workspace-1',
          fileReader: () => null,
          requestId: 'request-1',
        }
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
      {
        userId: 'user-1',
        workspaceId: 'workspace-1',
        fileReader: () => null,
        requestId: 'request-1',
      }
    )

    expect(result).toBeInstanceOf(Response)
    expect((result as Response).status).toBe(413)
    expect(mocks.download).not.toHaveBeenCalled()
  })
})
