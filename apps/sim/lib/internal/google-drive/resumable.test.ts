import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { utilsHelpersMock } from '@sim/testing/mocks/utils-helpers.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@sim/utils/helpers', () => utilsHelpersMock)

const { mockSecureFetchWithPinnedIP: mockFetch, mockValidateUrlWithDNS } = inputValidationMockFns

import { uploadGoogleDriveResumable } from '@/lib/internal/google-drive/resumable'

const SESSION = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x'
const CHUNK = 8 * 1024 * 1024

function reply(status: number, headers: Record<string, string> = {}, body: unknown = {}) {
  return new Response(status === 308 || status === 204 ? null : JSON.stringify(body), {
    status,
    headers,
  })
}

function upload(totalBytes: number) {
  return uploadGoogleDriveResumable({
    accessToken: 'token',
    content: Buffer.alloc(totalBytes, 1),
    contentType: 'application/pdf',
    initMethod: 'POST',
    initUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable',
    metadata: { name: 'big.pdf' },
  })
}

function sentRanges() {
  return mockFetch.mock.calls.slice(1).map(([, , options]) => options.headers['Content-Range'])
}

describe('uploadGoogleDriveResumable', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '142.250.0.1' })
  })

  it('resumes from the byte after the Range Google reports, not from what was sent', async () => {
    const total = CHUNK + 300_000
    mockFetch
      .mockResolvedValueOnce(reply(200, { location: SESSION }))
      .mockResolvedValueOnce(reply(308, { range: 'bytes=0-262143' }))
      .mockResolvedValueOnce(reply(308, { range: `bytes=0-${CHUNK + 262143}` }))
      .mockResolvedValueOnce(reply(201, {}, { id: 'file-1' }))

    const response = await upload(total)

    expect(response.status).toBe(201)
    expect(sentRanges()).toEqual([
      `bytes 0-${CHUNK - 1}/${total}`,
      `bytes 262144-${262144 + CHUNK - 1}/${total}`,
      `bytes ${CHUNK + 262144}-${total - 1}/${total}`,
    ])
    expect(mockFetch.mock.calls[0]?.[2].headers['X-Upload-Content-Length']).toBe(String(total))
  })

  it('queries the session after a 5xx or dropped connection and continues from its Range', async () => {
    const total = CHUNK + 10
    mockFetch
      .mockResolvedValueOnce(reply(200, { location: SESSION }))
      .mockResolvedValueOnce(reply(503))
      .mockResolvedValueOnce(reply(308, { range: `bytes=0-${CHUNK - 1}` }))
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(reply(201, {}, { id: 'file-1' }))

    const response = await upload(total)

    expect(response.status).toBe(201)
    expect(sentRanges()).toEqual([
      `bytes 0-${CHUNK - 1}/${total}`,
      `bytes */${total}`,
      `bytes ${CHUNK}-${total - 1}/${total}`,
      `bytes */${total}`,
    ])
  })

  it('fails with an expiry error when the session is gone', async () => {
    mockFetch
      .mockResolvedValueOnce(reply(200, { location: SESSION }))
      .mockResolvedValueOnce(reply(500))
      .mockResolvedValueOnce(reply(404))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({
      status: 404,
      body: { error: 'Google Drive upload session expired; run the upload again' },
    })
  })

  it('does not retry a 4xx rejection', async () => {
    mockFetch
      .mockResolvedValueOnce(reply(200, { location: SESSION }))
      .mockResolvedValueOnce(reply(403, {}, { error: { message: 'Storage quota exceeded' } }))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({
      status: 403,
      body: { error: 'Storage quota exceeded' },
    })
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('gives up after repeated failures instead of looping', async () => {
    mockFetch.mockResolvedValueOnce(reply(200, { location: SESSION }))
    mockFetch.mockImplementation(async () => reply(503))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({ status: 503 })
    expect(mockFetch).toHaveBeenCalledTimes(7)
  })

  it('gives up when chunks keep failing even though status queries succeed', async () => {
    const CALL_LIMIT = 50
    let calls = 0
    mockFetch.mockImplementation(
      async (_url: string, _ip: string, options: { headers: Record<string, string> }) => {
        calls++
        if (calls > CALL_LIMIT) throw new Error('upload kept retrying past the call limit')
        if (calls === 1) return reply(200, { location: SESSION })
        return options.headers['Content-Range']?.startsWith('bytes */') ? reply(308) : reply(503)
      }
    )

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({ status: 503 })
    expect(calls).toBeLessThanOrEqual(12)
  })

  it('fails instead of spinning when the session reports every byte without finishing', async () => {
    const CALL_LIMIT = 50
    let calls = 0
    const total = CHUNK + 1
    mockFetch.mockImplementation(async () => {
      calls++
      if (calls > CALL_LIMIT) throw new Error('upload kept retrying past the call limit')
      if (calls === 1) return reply(200, { location: SESSION })
      return reply(308, { range: `bytes=0-${total - 1}` })
    })

    await expect(upload(total)).rejects.toMatchObject({ status: 502 })
    expect(calls).toBeLessThanOrEqual(8)
  })

  it('refuses a session URI on another origin', async () => {
    mockFetch.mockResolvedValueOnce(reply(200, { location: 'https://evil.example/upload' }))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({ status: 502 })
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})
