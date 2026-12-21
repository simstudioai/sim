import { Readable } from 'node:stream'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import { fileUtilsMock, fileUtilsMockFns } from '@sim/testing/mocks/file-utils.mock'
import { filesAuthorizationMock } from '@sim/testing/mocks/files-authorization.mock'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { assert, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isInternalToolFileResult,
  type StoredToolFile,
} from '@/lib/internal/tool-operations/file-result'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

vi.mock('@/lib/uploads/utils/file', () => fileUtilsMock)

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { OneDriveOperationError } from '@/lib/internal/onedrive/errors'
import {
  copyOneDriveItem,
  downloadOneDriveFile,
  uploadOneDriveFile,
} from '@/lib/internal/onedrive/operations'

const { mockGetExtensionFromMimeType } = fileUtilsMockFns
const { mockSecureFetchWithPinnedIP, mockValidateUrlWithDNS } = inputValidationMockFns

describe('downloadOneDriveFile', () => {
  beforeEach(() => {
    mockGetExtensionFromMimeType.mockReturnValue('bin')
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '203.0.113.1' })
    mockSecureFetchWithPinnedIP
      .mockResolvedValueOnce(
        Response.json({ id: 'file-1', name: 'report.pdf', file: { mimeType: 'application/pdf' } })
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])))
  })

  it('pins metadata and content requests and returns a bounded file envelope', async () => {
    const controller = new AbortController()
    const result = await downloadOneDriveFile(
      { accessToken: 'token', fileId: 'file-1' },
      { signal: controller.signal }
    )

    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(2)
    expect(mockSecureFetchWithPinnedIP.mock.calls[0][0]).toContain('/me/drive/items/file-1')
    expect(mockSecureFetchWithPinnedIP.mock.calls[1][2]).toEqual(
      expect.objectContaining({ signal: controller.signal })
    )
    assert(isInternalToolFileResult(result))
    expect(result.files).toEqual([
      {
        name: 'report.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from([1, 2, 3]),
      },
    ])
    const storedFile: StoredToolFile = {
      id: 'stored-file-1',
      key: 'execution/stored-file-1',
      url: '/api/files/serve/stored-file-1',
      name: 'report.pdf',
      type: 'application/pdf',
      mimeType: 'application/pdf',
      size: 3,
      context: 'execution',
    }
    expect(result.present([storedFile])).toEqual({ success: true, output: { file: storedFile } })
  })
})

const MiB = 1024 * 1024
const FRAGMENT_UNIT = 320 * 1024
const UPLOAD_URL = 'https://contoso-my.sharepoint.com/upload/session-1'

/** A stored file streamed in odd-sized chunks, so fragment boundaries never line up with reads. */
function storedBytes(total: number): Readable {
  let sent = 0
  return Readable.from(
    (function* () {
      while (sent < total) {
        const size = Math.min(3 * MiB + 7, total - sent)
        sent += size
        yield Buffer.alloc(size, 1)
      }
    })()
  )
}

describe('OneDrive item IDs', () => {
  it.each(['..', '.', 'folder/file-1'])(
    'refuses %s before any request carries the token',
    async (fileId) => {
      await expect(
        downloadOneDriveFile({ accessToken: 'token', fileId }, {})
      ).rejects.toMatchObject({ status: 400 })
      await expect(
        copyOneDriveItem({ accessToken: 'token', fileId, destinationFolderId: 'folder-2' }, {})
      ).rejects.toMatchObject({ status: 400 })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
      expect(inputValidationMockFns.mockSecureFetchWithValidation).not.toHaveBeenCalled()
    }
  )
})

describe('uploadOneDriveFile over the simple-upload limit', () => {
  const total = 260 * MiB + 12_345
  const largeFile = { id: 'f', key: 'execution/w/x/y/big.bin', name: 'big.bin', size: total }
  const { mockDownloadFileStream, mockHeadObject } = storageServiceMockFns
  const { mockSecureFetchWithValidation } = inputValidationMockFns

  beforeEach(() => {
    mockHeadObject.mockResolvedValue({ size: total })
    mockDownloadFileStream.mockImplementation(async () => storedBytes(total))
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '203.0.113.1' })
  })

  function graphAnswers(onFragment: (range: string) => Response) {
    mockSecureFetchWithValidation.mockResolvedValueOnce(Response.json({ uploadUrl: UPLOAD_URL }))
    mockSecureFetchWithPinnedIP.mockImplementation(
      async (_url: string, _ip: string, init: RequestInit) => {
        if (init.method === 'DELETE') return new Response(null, { status: 204 })
        return onFragment(new Headers(init.headers).get('content-range') ?? '')
      }
    )
  }

  const upload = () =>
    uploadOneDriveFile(
      { accessToken: 'token', fileName: 'big.bin', file: largeFile, conflictBehavior: null },
      { userId: 'user-1', workspaceId: 'workspace-1', fileReader: () => null }
    )

  it('streams fragments Graph accepts and returns the created item', async () => {
    graphAnswers((range) =>
      range.endsWith(`-${total - 1}/${total}`)
        ? Response.json({ id: 'item-1', name: 'big.bin', size: total }, { status: 201 })
        : Response.json({ nextExpectedRanges: [] }, { status: 202 })
    )

    const result = await upload()

    expect(result.output.file).toMatchObject({ id: 'item-1', size: total })
    const [, sessionInit] = mockSecureFetchWithValidation.mock.calls[0]
    expect(JSON.parse(sessionInit.body)).toEqual({
      item: { '@microsoft.graph.conflictBehavior': 'replace' },
    })

    const fragments = mockSecureFetchWithPinnedIP.mock.calls
    let expectedStart = 0
    fragments.forEach(([url, , init], index) => {
      expect(url).toBe(UPLOAD_URL)
      const headers = new Headers(init.headers)
      expect(headers.has('authorization')).toBe(false)
      const [, start, end, size] =
        /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get('content-range') ?? '') ?? []
      expect(Number(start)).toBe(expectedStart)
      expect(Number(size)).toBe(total)
      const length = Number(end) - Number(start) + 1
      expect(init.body.length).toBe(length)
      expect(length).toBeLessThan(60 * MiB)
      if (index < fragments.length - 1) expect(length % FRAGMENT_UNIT).toBe(0)
      expectedStart = Number(end) + 1
    })
    expect(expectedStart).toBe(total)
  })

  it('cancels the session and reports Graph’s status when a fragment is rejected', async () => {
    graphAnswers(() => new Response('{"error":{"message":"quota"}}', { status: 507 }))

    await expect(upload()).rejects.toMatchObject({ status: 507 })
    const last = mockSecureFetchWithPinnedIP.mock.calls.at(-1)
    expect(last?.[0]).toBe(UPLOAD_URL)
    expect(last?.[2].method).toBe('DELETE')
  })

  it('fails instead of finishing when storage holds fewer bytes than its recorded size', async () => {
    mockDownloadFileStream.mockImplementation(async () => storedBytes(total - FRAGMENT_UNIT))
    graphAnswers(() => Response.json({}, { status: 202 }))

    await expect(upload()).rejects.toBeInstanceOf(OneDriveOperationError)
    expect(mockSecureFetchWithPinnedIP.mock.calls.at(-1)?.[2].method).toBe('DELETE')
  })

  it('never commits a prefix when storage holds more bytes than the declared total', async () => {
    const boundary = 26 * 32 * FRAGMENT_UNIT
    mockHeadObject.mockResolvedValue({ size: boundary })
    graphAnswers((range) =>
      range.endsWith(`-${boundary - 1}/${boundary}`)
        ? Response.json({ id: 'item-1' }, { status: 201 })
        : Response.json({}, { status: 202 })
    )

    await expect(
      uploadOneDriveFile(
        { accessToken: 'token', fileName: 'big.bin', file: largeFile },
        { userId: 'user-1', workspaceId: 'workspace-1', fileReader: () => null }
      )
    ).rejects.toBeInstanceOf(OneDriveOperationError)
    const sentRanges = mockSecureFetchWithPinnedIP.mock.calls
      .map(([, , init]) => new Headers(init.headers).get('content-range'))
      .filter(Boolean)
    expect(sentRanges.some((range) => range?.includes(`-${boundary - 1}/`))).toBe(false)
    expect(mockSecureFetchWithPinnedIP.mock.calls.at(-1)?.[2].method).toBe('DELETE')
  })

  it('still cancels the remote session when the run is cancelled mid-upload', async () => {
    const controller = new AbortController()
    graphAnswers(() => {
      controller.abort()
      return Response.json({}, { status: 202 })
    })

    await expect(
      uploadOneDriveFile(
        { accessToken: 'token', fileName: 'big.bin', file: largeFile },
        {
          userId: 'user-1',
          workspaceId: 'workspace-1',
          fileReader: () => null,
          signal: controller.signal,
        }
      )
    ).rejects.toThrow()
    const last = mockSecureFetchWithPinnedIP.mock.calls.at(-1)
    expect(last?.[0]).toBe(UPLOAD_URL)
    expect(last?.[2].method).toBe('DELETE')
    expect(last?.[2].signal.aborted).toBe(false)
  })

  it('uses the simple upload when the stored object is under the limit despite a larger recorded size', async () => {
    mockHeadObject.mockResolvedValue({ size: 3 })
    fileUtilsServerMockFns.mockDownloadServableFileFromStorage.mockResolvedValueOnce({
      buffer: Buffer.from([1, 2, 3]),
      contentType: 'application/octet-stream',
    })
    mockSecureFetchWithValidation.mockResolvedValueOnce(
      Response.json({ id: 'item-1', name: 'big.bin', size: 3 }, { status: 201 })
    )

    await upload()

    expect(mockDownloadFileStream).not.toHaveBeenCalled()
    expect(
      fileUtilsServerMockFns.mockDownloadServableFileFromStorage.mock.calls[0][0]
    ).toMatchObject({ size: 3 })
    expect(mockSecureFetchWithValidation.mock.calls[0][0]).toMatch(/:\/content$/)
  })

  it('streams a stored object over the limit even when its recorded size is small', async () => {
    graphAnswers((range) =>
      range.endsWith(`-${total - 1}/${total}`)
        ? Response.json({ id: 'item-1', size: total }, { status: 201 })
        : Response.json({}, { status: 202 })
    )

    const result = await uploadOneDriveFile(
      { accessToken: 'token', fileName: 'big.bin', file: { ...largeFile, size: 1024 } },
      { userId: 'user-1', workspaceId: 'workspace-1', fileReader: () => null }
    )

    expect(result.output.file).toMatchObject({ id: 'item-1' })
    expect(mockDownloadFileStream).toHaveBeenCalledTimes(1)
  })

  it('keeps generated documents on the simple-upload limit instead of streaming their source', async () => {
    fileUtilsServerMockFns.mockDownloadServableFileFromStorage.mockRejectedValueOnce(
      new PayloadSizeLimitError({
        label: 'storage file download',
        maxBytes: 250 * MiB,
        observedBytes: total,
      })
    )
    await expect(
      uploadOneDriveFile(
        {
          accessToken: 'token',
          fileName: 'report.pdf',
          file: {
            ...largeFile,
            name: 'report.pdf',
            key: 'execution/w/x/y/report.pdf',
            type: 'text/x-pdflibjs',
          },
        },
        { userId: 'user-1', workspaceId: 'workspace-1', fileReader: () => null }
      )
    ).rejects.toMatchObject({ status: 400 })
    expect(mockDownloadFileStream).not.toHaveBeenCalled()
  })
})
