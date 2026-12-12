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

  /** Uploads two fragments, answering each request with the next response or failing it with the next error. */
  async function answerWith(answers: Array<Response | Error>, signal?: AbortSignal) {
    mockSecureFetchWithPinnedIP.mockImplementation(async () => {
      const answer = answers.shift()
      if (!answer) throw new Error('unexpected request')
      if (answer instanceof Error) throw answer
      return answer
    })
    const outcome = await uploadToGraphSession({
      uploadUrl: 'https://contoso-my.sharepoint.com/upload/session-1',
      content: [Buffer.alloc(DRIVE_UPLOAD_FRAGMENT_BYTES + 1)],
      totalBytes: DRIVE_UPLOAD_FRAGMENT_BYTES + 1,
      fragmentBytes: DRIVE_UPLOAD_FRAGMENT_BYTES,
      signal,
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
  const cancelled = () => new Response(null, { status: 204 })
  const dropped = (code = 'ECONNRESET') => Object.assign(new Error('socket hang up'), { code })
  /** An answer whose body fails while it is being read. */
  const brokenBody = (status: number, fail: () => Error) =>
    new Response(
      new ReadableStream(
        {
          pull(controller) {
            controller.error(fail())
          },
        },
        { highWaterMark: 0 }
      ),
      { status }
    )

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
      cancelled(),
    ])
    expect(outcome).toMatchObject({ error: { status: 503, message: 'failed' } })
    expect(requests).toEqual([first, first, first, 'DELETE'])
  })

  it('does not retry a full drive', async () => {
    const { outcome, requests } = await answerWith([failed(507), cancelled()])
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
      cancelled(),
    ])
    expect(outcome).toMatchObject({ error: { status: 416 } })
    expect(requests).toEqual([first, first, 'GET', 'DELETE'])
  })

  it.each(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET'])(
    'sends the same range again when the connection fails with %s',
    async (code) => {
      const { outcome, requests } = await answerWith([dropped(code), accepted(), created()])
      expect(outcome).toEqual({ item: { id: 'item-1' } })
      expect(requests).toEqual([first, first, last])
    }
  )

  it('sends the same range again when the connection drops during the answer', async () => {
    const { outcome, requests } = await answerWith([
      brokenBody(202, () => dropped('ERR_STREAM_PREMATURE_CLOSE')),
      accepted(),
      created(),
    ])
    expect(outcome).toEqual({ item: { id: 'item-1' } })
    expect(requests).toEqual([first, first, last])
  })

  it.each([401, 403, 507])(
    'does not retry a %d when the connection drops before its message is read',
    async (status) => {
      const { outcome, requests } = await answerWith([brokenBody(status, dropped), cancelled()])
      expect(outcome).toMatchObject({ error: { status } })
      expect(requests).toEqual([first, 'DELETE'])
    }
  )

  it('continues when a dropped range turns out to be stored already', async () => {
    const { outcome, requests } = await answerWith([
      dropped(),
      failed(416),
      Response.json({ nextExpectedRanges: [`${DRIVE_UPLOAD_FRAGMENT_BYTES}-`] }),
      created(),
    ])
    expect(outcome).toEqual({ item: { id: 'item-1' } })
    expect(requests).toEqual([first, first, 'GET', last])
  })

  it('finishes when the connection drops on the last range and Graph did not store it', async () => {
    const { outcome, requests } = await answerWith([accepted(), dropped(), created()])
    expect(outcome).toEqual({ item: { id: 'item-1' } })
    expect(requests).toEqual([first, last, last])
  })

  it('gives up after three dropped connections and cancels the session', async () => {
    const error = dropped()
    const { outcome, requests } = await answerWith([dropped(), dropped(), error, cancelled()])
    expect(outcome).toEqual({ error })
    expect(requests).toEqual([first, first, first, 'DELETE'])
  })

  it('does not retry a refused request', async () => {
    const error = new Error('Too many redirects (max: 5)')
    const { outcome, requests } = await answerWith([error, cancelled()])
    expect(outcome).toEqual({ error })
    expect(requests).toEqual([first, 'DELETE'])
  })

  it('does not retry when the run is cancelled while the answer is being read', async () => {
    const run = new AbortController()
    const answer = brokenBody(202, () => {
      run.abort()
      return dropped('ERR_STREAM_PREMATURE_CLOSE')
    })
    const { outcome, requests } = await answerWith([answer, cancelled()], run.signal)
    expect(outcome).toMatchObject({ error: { name: 'AbortError' } })
    expect(requests).toEqual([first, 'DELETE'])
  })

  describe.each([
    ['a dropped connection', () => dropped()],
    ['a server error', () => failed(503)],
  ])('after %s on the last range', (_label, interrupted) => {
    it.each([404, 409, 412, 416])('reports a %d as an unconfirmed upload', async (status) => {
      const { outcome, requests } = await answerWith([
        accepted(),
        interrupted(),
        failed(status),
        cancelled(),
      ])
      expect(outcome).toMatchObject({
        error: { status: 502, message: expect.stringContaining('did not confirm') },
      })
      expect(requests).toEqual([first, last, last, 'DELETE'])
    })

    it('reports a full drive as it is', async () => {
      const { outcome } = await answerWith([accepted(), interrupted(), failed(507), cancelled()])
      expect(outcome).toMatchObject({ error: { status: 507, message: 'failed' } })
    })
  })

  it.each([409, 412])(
    'reports a %d as it is when Graph only throttled the last range',
    async (status) => {
      const { outcome } = await answerWith([accepted(), failed(429), failed(status), cancelled()])
      expect(outcome).toMatchObject({ error: { status, message: 'failed' } })
    }
  )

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
