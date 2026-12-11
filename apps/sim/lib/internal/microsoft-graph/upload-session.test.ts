import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { utilsHelpersMock } from '@sim/testing/mocks/utils-helpers.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@sim/utils/helpers', () => utilsHelpersMock)

import {
  DRIVE_UPLOAD_FRAGMENT_BYTES,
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
    ['chunks larger than a fragment', DRIVE_UPLOAD_FRAGMENT_BYTES * 2 + 5],
  ])('delivers every byte in order from %s', async (_label, chunkBytes) => {
    const file = Buffer.alloc(DRIVE_UPLOAD_FRAGMENT_BYTES * 3 + 77)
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
      fragmentBytes: DRIVE_UPLOAD_FRAGMENT_BYTES,
    })

    expect(item).toEqual({ id: 'item-1' })
    expect(received.map((fragment) => fragment.length)).toEqual([
      DRIVE_UPLOAD_FRAGMENT_BYTES,
      DRIVE_UPLOAD_FRAGMENT_BYTES,
      DRIVE_UPLOAD_FRAGMENT_BYTES,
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
        fragmentBytes: DRIVE_UPLOAD_FRAGMENT_BYTES,
        signal: AbortSignal.abort(),
      })
    ).rejects.toThrow()
    expect(mockSecureFetchWithPinnedIP.mock.calls.map(([, , init]) => init.method)).toEqual([
      'DELETE',
    ])
  })

  /** Uploads two fragments, answering each request with the next response. */
  async function answerWith(responses: Response[]) {
    mockSecureFetchWithPinnedIP.mockImplementation(async () => {
      const response = responses.shift()
      if (!response) throw new Error('unexpected request')
      return response
    })
    const outcome = await uploadToGraphSession({
      uploadUrl: 'https://contoso-my.sharepoint.com/upload/session-1',
      content: [Buffer.alloc(DRIVE_UPLOAD_FRAGMENT_BYTES + 1)],
      totalBytes: DRIVE_UPLOAD_FRAGMENT_BYTES + 1,
      fragmentBytes: DRIVE_UPLOAD_FRAGMENT_BYTES,
    }).then(
      (item) => ({ item }),
      (error: unknown) => ({ error })
    )
    const requests = mockSecureFetchWithPinnedIP.mock.calls.map(
      ([, , { method, headers }]) => headers?.['Content-Range'] ?? method
    )
    return { outcome, requests }
  }

  const first = `bytes 0-${DRIVE_UPLOAD_FRAGMENT_BYTES - 1}/${DRIVE_UPLOAD_FRAGMENT_BYTES + 1}`
  const last = `bytes ${DRIVE_UPLOAD_FRAGMENT_BYTES}-${DRIVE_UPLOAD_FRAGMENT_BYTES}/${DRIVE_UPLOAD_FRAGMENT_BYTES + 1}`
  const accepted = () => Response.json({}, { status: 202 })
  const created = () => Response.json({ id: 'item-1' }, { status: 201 })
  const failed = (status: number) => Response.json({ error: { message: 'failed' } }, { status })

  it.each([429, 503])('sends the same range again after a %d', async (status) => {
    const { outcome, requests } = await answerWith([failed(status), accepted(), created()])
    expect(outcome).toEqual({ item: { id: 'item-1' } })
    expect(requests).toEqual([first, first, last])
  })

  it('gives up after three attempts and cancels the session', async () => {
    const { outcome, requests } = await answerWith([
      failed(503),
      failed(503),
      failed(503),
      new Response(null, { status: 204 }),
    ])
    expect(outcome).toMatchObject({ error: { status: 503, message: 'failed' } })
    expect(requests).toEqual([first, first, first, 'DELETE'])
  })

  it('does not retry a full drive', async () => {
    const { outcome, requests } = await answerWith([
      failed(507),
      new Response(null, { status: 204 }),
    ])
    expect(outcome).toMatchObject({ error: { status: 507 } })
    expect(requests).toEqual([first, 'DELETE'])
  })

  it('continues when a retried range turns out to be stored already', async () => {
    const { outcome, requests } = await answerWith([
      failed(503),
      failed(416),
      Response.json({ nextExpectedRanges: [`${DRIVE_UPLOAD_FRAGMENT_BYTES}-`] }),
      created(),
    ])
    expect(outcome).toEqual({ item: { id: 'item-1' } })
    expect(requests).toEqual([first, first, 'GET', last])
  })

  it('fails when a retried range is refused and the session does not hold it', async () => {
    const { outcome, requests } = await answerWith([
      failed(503),
      failed(416),
      Response.json({ nextExpectedRanges: ['0-'] }),
      new Response(null, { status: 204 }),
    ])
    expect(outcome).toMatchObject({ error: { status: 416 } })
    expect(requests).toEqual([first, first, 'GET', 'DELETE'])
  })

  it('cancels the session and fails when Graph accepts the last fragment without finishing', async () => {
    mockSecureFetchWithPinnedIP.mockImplementation(async () => new Response(null, { status: 202 }))

    await expect(
      uploadToGraphSession({
        uploadUrl: 'https://contoso-my.sharepoint.com/upload/session-1',
        content: [Buffer.from('file')],
        totalBytes: 4,
        fragmentBytes: DRIVE_UPLOAD_FRAGMENT_BYTES,
      })
    ).rejects.toMatchObject({ status: 502 })
    expect(mockSecureFetchWithPinnedIP.mock.calls.at(-1)?.[2].method).toBe('DELETE')
  })
})
