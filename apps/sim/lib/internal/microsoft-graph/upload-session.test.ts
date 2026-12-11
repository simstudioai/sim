import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import {
  ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
  uploadToGraphSession,
} from '@/lib/internal/microsoft-graph/upload-session'

const { mockSecureFetchWithPinnedIP, mockValidateUrlWithDNS } = inputValidationMockFns

describe('uploadToGraphSession', () => {
  beforeEach(() => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '203.0.113.1' })
  })

  it.each([
    ['one in-memory buffer', Number.POSITIVE_INFINITY],
    ['chunks smaller than a fragment', 3_000_001],
    ['chunks larger than a fragment', ONEDRIVE_UPLOAD_FRAGMENT_BYTES * 2 + 5],
  ])('delivers every byte in order from %s', async (_label, chunkBytes) => {
    const file = Buffer.alloc(ONEDRIVE_UPLOAD_FRAGMENT_BYTES * 3 + 77)
    for (let i = 0; i < file.length; i += 4096) file.writeUInt32LE(i, i)
    const chunks: Buffer[] = []
    for (let i = 0; i < file.length; i += chunkBytes) chunks.push(file.subarray(i, i + chunkBytes))
    const received: Buffer[] = []
    mockSecureFetchWithPinnedIP.mockImplementation(async (_url, _ip, { body }) => {
      received.push(Buffer.from(body))
      return received.length === 4
        ? Response.json({ id: 'item-1' }, { status: 201 })
        : Response.json({}, { status: 202 })
    })

    const item = await uploadToGraphSession({
      uploadUrl: 'https://contoso-my.sharepoint.com/upload/session-1',
      content: chunks,
      totalBytes: file.length,
      fragmentBytes: ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
    })

    expect(item).toEqual({ id: 'item-1' })
    expect(received.map((fragment) => fragment.length)).toEqual([
      ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
      ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
      ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
      77,
    ])
    expect(Buffer.concat(received).equals(file)).toBe(true)
  })

  it('cancels the session when the run is cancelled before the first fragment', async () => {
    mockSecureFetchWithPinnedIP.mockImplementation(async () => new Response(null, { status: 204 }))

    await expect(
      uploadToGraphSession({
        uploadUrl: 'https://contoso-my.sharepoint.com/upload/session-1',
        content: [Buffer.from('file')],
        totalBytes: 4,
        fragmentBytes: ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
        signal: AbortSignal.abort(),
      })
    ).rejects.toThrow()
    expect(mockSecureFetchWithPinnedIP.mock.calls.map(([, , init]) => init.method)).toEqual([
      'DELETE',
    ])
  })

  it('cancels the session and fails when Graph accepts the last fragment without finishing', async () => {
    mockSecureFetchWithPinnedIP.mockImplementation(async () => new Response(null, { status: 202 }))

    await expect(
      uploadToGraphSession({
        uploadUrl: 'https://contoso-my.sharepoint.com/upload/session-1',
        content: [Buffer.from('file')],
        totalBytes: 4,
        fragmentBytes: ONEDRIVE_UPLOAD_FRAGMENT_BYTES,
      })
    ).rejects.toMatchObject({ status: 502 })
    expect(mockSecureFetchWithPinnedIP.mock.calls.at(-1)?.[2].method).toBe('DELETE')
  })
})
