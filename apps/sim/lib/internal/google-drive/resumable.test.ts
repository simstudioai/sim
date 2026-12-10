import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@/lib/internal/google-drive/client', () => ({
  googleApiErrorMessage: (data: { error?: { message?: string } }, fallback: string) =>
    data.error?.message || fallback,
  requestGoogleDrive: mocks.request,
  responseErrorObject: async (response: { json: () => Promise<unknown> }) => response.json(),
}))

vi.mock('@sim/utils/helpers', () => ({ interruptibleSleep: async () => {} }))

import { uploadGoogleDriveResumable } from '@/lib/internal/google-drive/resumable'

const SESSION = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=x'
const CHUNK = 8 * 1024 * 1024

function reply(status: number, headers: Record<string, string> = {}, body: unknown = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: new Headers(headers),
    body: null,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => new ArrayBuffer(0),
  }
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
  return mocks.request.mock.calls.slice(1).map(([options]) => options.headers['Content-Range'])
}

describe('uploadGoogleDriveResumable', () => {
  beforeEach(() => {
    mocks.request.mockReset()
  })

  it('resumes from the byte after the Range Google reports, not from what was sent', async () => {
    const total = CHUNK + 300_000
    mocks.request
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
    expect(mocks.request.mock.calls[0]?.[0].headers['X-Upload-Content-Length']).toBe(String(total))
  })

  it('queries the session after a 5xx or dropped connection and continues from its Range', async () => {
    const total = CHUNK + 10
    mocks.request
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
    mocks.request
      .mockResolvedValueOnce(reply(200, { location: SESSION }))
      .mockResolvedValueOnce(reply(500))
      .mockResolvedValueOnce(reply(404))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({
      status: 404,
      body: { error: 'Google Drive upload session expired; run the upload again' },
    })
  })

  it('does not retry a 4xx rejection', async () => {
    mocks.request
      .mockResolvedValueOnce(reply(200, { location: SESSION }))
      .mockResolvedValueOnce(reply(403, {}, { error: { message: 'Storage quota exceeded' } }))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({
      status: 403,
      body: { error: 'Storage quota exceeded' },
    })
    expect(mocks.request).toHaveBeenCalledTimes(2)
  })

  it('gives up after repeated failures instead of looping', async () => {
    mocks.request.mockResolvedValueOnce(reply(200, { location: SESSION }))
    mocks.request.mockResolvedValue(reply(503))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({ status: 503 })
    expect(mocks.request).toHaveBeenCalledTimes(7)
  })

  it('gives up when chunks keep failing even though status queries succeed', async () => {
    const CALL_LIMIT = 50
    let calls = 0
    mocks.request.mockImplementation(async (options: { headers: Record<string, string> }) => {
      calls++
      if (calls > CALL_LIMIT) throw new Error('upload kept retrying past the call limit')
      if (calls === 1) return reply(200, { location: SESSION })
      return options.headers['Content-Range']?.startsWith('bytes */') ? reply(308) : reply(503)
    })

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({ status: 503 })
    expect(calls).toBeLessThanOrEqual(12)
  })

  it('backs off instead of spinning when the session reports every byte without finishing', async () => {
    const CALL_LIMIT = 50
    let calls = 0
    const total = CHUNK + 1
    mocks.request.mockImplementation(async () => {
      calls++
      if (calls > CALL_LIMIT) throw new Error('upload kept retrying past the call limit')
      if (calls === 1) return reply(200, { location: SESSION })
      return reply(308, { range: `bytes=0-${total - 1}` })
    })

    await expect(upload(total)).rejects.toMatchObject({ status: 502 })
    expect(calls).toBeLessThanOrEqual(8)
  })

  it('refuses a session URI on another origin', async () => {
    mocks.request.mockResolvedValueOnce(reply(200, { location: 'https://evil.example/upload' }))

    await expect(upload(CHUNK + 1)).rejects.toMatchObject({ status: 502 })
    expect(mocks.request).toHaveBeenCalledTimes(1)
  })
})
