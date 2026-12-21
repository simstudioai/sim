import { jsonResponse } from '@sim/testing/helpers/http'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { splunkDestination } from '@/ee/data-drains/lib/destinations/splunk'
import { splunkConfigSchema } from '@/ee/data-drains/lib/destinations/splunk-config'

const config = { url: 'https://http-inputs-acme.splunkcloud.com', index: 'sim_audit' }
const credentials = { token: '11111111-2222-4333-8444-555555555555' }
const metadata = {
  drainId: 'drain-1',
  runId: 'run-1',
  source: 'audit_logs' as const,
  sequence: 0,
  rowCount: 1,
  runStartedAt: new Date('2026-12-01T12:00:00Z'),
}
const row = { id: 'event-1', createdAt: '2026-11-30T08:00:00.250Z', action: 'workflow.updated' }
const network = inputValidationMockFns.mockSecureFetchWithPinnedIP
const success = () => jsonResponse({ text: 'Success', code: 0 })

function delivery(rows: Record<string, unknown>[] = [row]) {
  return {
    body: Buffer.from(`${rows.map((value) => JSON.stringify(value)).join('\n')}\n`),
    contentType: 'application/x-ndjson' as const,
    metadata: { ...metadata, rowCount: rows.length },
    signal: new AbortController().signal,
  }
}

function sentEvents(callIndex: number): Record<string, unknown>[] {
  const body: string = network.mock.calls[callIndex][2].body
  return body.split('\n').map((line) => JSON.parse(line))
}

beforeEach(() => {
  inputValidationMockFns.mockValidateUrlWithDNS.mockReset()
  inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
    isValid: true,
    resolvedIP: '34.1.2.3',
  })
  network.mockReset()
  network.mockImplementation(async () => success())
})

describe('Splunk HEC delivery', () => {
  it('posts concatenated events with the HEC token, a channel, and the pinned address', async () => {
    const second = { ...row, id: 'event-2' }
    await splunkDestination.openSession({ config, credentials }).deliver(delivery([row, second]))

    expect(network).toHaveBeenCalledTimes(1)
    const [url, ip, init] = network.mock.calls[0]
    expect(url).toBe('https://http-inputs-acme.splunkcloud.com/services/collector/event')
    expect(ip).toBe('34.1.2.3')
    expect(init.profile).toBe('configuredEndpoint')
    expect(init.maxRedirects).toBe(0)
    expect(init.headers.Authorization).toBe(`Splunk ${credentials.token}`)
    expect(init.headers['X-Splunk-Request-Channel']).toMatch(/^[0-9a-f-]{36}$/)
    expect(sentEvents(0)).toEqual([
      {
        time: Date.parse(row.createdAt) / 1000,
        source: 'sim',
        sourcetype: 'sim:audit_logs',
        index: 'sim_audit',
        event: row,
        fields: { sim_drain_id: 'drain-1', sim_run_id: 'run-1', sim_source: 'audit_logs' },
      },
      expect.objectContaining({ event: second }),
    ])
  })

  it.each([
    ['workflow_logs', 'startedAt'],
    ['job_logs', 'startedAt'],
    ['copilot_runs', 'startedAt'],
    ['audit_logs', 'createdAt'],
    ['copilot_chats', 'createdAt'],
  ] as const)('stamps %s events with the row %s time', async (source, field) => {
    const sourceRow = {
      id: 'r',
      createdAt: '2026-11-29T10:00:00.000Z',
      startedAt: '2026-11-28T09:30:00.500Z',
    }
    await splunkDestination
      .openSession({ config, credentials })
      .deliver({ ...delivery([sourceRow]), metadata: { ...metadata, source } })
    expect(sentEvents(0)[0]).toMatchObject({
      time: Date.parse(sourceRow[field]) / 1000,
      sourcetype: `sim:${source}`,
    })
  })

  it('falls back to the run start when a row has no parseable time, and honors a custom sourcetype', async () => {
    await splunkDestination
      .openSession({ config: { ...config, sourcetype: 'sim_json' }, credentials })
      .deliver(delivery([{ id: 'event-1', createdAt: 'not a date' }]))
    expect(sentEvents(0)[0]).toMatchObject({
      time: metadata.runStartedAt.getTime() / 1000,
      sourcetype: 'sim_json',
    })
  })

  it('splits batches at 1 MB and checkpoints each accepted batch before sending the next', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      ...row,
      id: `event-${index}`,
      text: '🙂'.repeat(25_000),
    }))
    const acknowledged: number[] = []
    const sent: { bytes: number; firstId: string; acknowledgedBefore: number }[] = []
    network.mockImplementation(async (_url, _ip, init) => {
      const first = JSON.parse(init.body.split('\n')[0]) as { event: { id: string } }
      sent.push({
        bytes: Buffer.byteLength(init.body),
        firstId: first.event.id,
        acknowledgedBefore: acknowledged.reduce((a, b) => a + b, 0),
      })
      return success()
    })
    await splunkDestination.openSession({ config, credentials }).deliver({
      ...delivery(rows),
      acknowledge: async ({ rowCount }) => {
        acknowledged.push(rowCount)
      },
    })
    expect(acknowledged.length).toBeGreaterThan(1)
    expect(acknowledged.reduce((a, b) => a + b, 0)).toBe(rows.length)
    for (const request of sent) {
      expect(request.bytes).toBeLessThanOrEqual(1_000_000)
      expect(request.firstId).toBe(`event-${request.acknowledgedBefore}`)
    }
  })

  it('delivers an event larger than one request without its largest field, naming it', async () => {
    await splunkDestination
      .openSession({ config, credentials })
      .deliver(delivery([{ ...row, text: 'x'.repeat(1_000_001) }]))
    expect(sentEvents(0)).toEqual([
      expect.objectContaining({ event: { ...row, truncatedFields: ['text'] } }),
    ])
  })

  it('fails fast on an invalid token with the HEC reason and the token redacted', async () => {
    network.mockResolvedValueOnce(
      jsonResponse({ text: `Invalid token ${credentials.token}`, code: 4 }, 403)
    )
    const error = await splunkDestination
      .openSession({ config, credentials })
      .deliver(delivery())
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/HTTP 403: Invalid token .* \(code 4\)/)
    expect((error as Error).message).not.toContain(credentials.token)
    expect(network).toHaveBeenCalledTimes(1)
  })

  it('retries a busy server and succeeds once HEC accepts', async () => {
    vi.useFakeTimers()
    try {
      network.mockResolvedValueOnce(jsonResponse({ text: 'Server is busy', code: 9 }, 503))
      const settled = splunkDestination.openSession({ config, credentials }).deliver(delivery())
      await vi.runAllTimersAsync()
      await expect(settled).resolves.toMatchObject({ locator: expect.stringContaining('run-1-0') })
      expect(network).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('checkpoints an ack-enabled batch only after HEC confirms it was indexed', async () => {
    vi.useFakeTimers()
    try {
      const events: string[] = []
      network.mockImplementation(async (url: string) => {
        if (url.endsWith('/services/collector/event')) {
          events.push('accepted')
          return jsonResponse({ text: 'Success', code: 0, ackId: 7 })
        }
        events.push('polled')
        return jsonResponse({ acks: { 7: events.filter((e) => e === 'polled').length > 1 } })
      })
      const settled = splunkDestination.openSession({ config, credentials }).deliver({
        ...delivery(),
        acknowledge: async () => {
          events.push('checkpointed')
        },
      })
      await vi.runAllTimersAsync()
      await settled
      expect(events).toEqual(['accepted', 'polled', 'polled', 'checkpointed'])
      const [ackUrl, , ackInit] = network.mock.calls[1]
      expect(ackUrl).toBe('https://http-inputs-acme.splunkcloud.com/services/collector/ack')
      expect(JSON.parse(ackInit.body)).toEqual({ acks: [7] })
      expect(ackInit.headers['X-Splunk-Request-Channel']).toBe(
        network.mock.calls[0][2].headers['X-Splunk-Request-Channel']
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails without checkpointing when indexing is never confirmed', async () => {
    vi.useFakeTimers()
    try {
      network.mockImplementation(async (url: string) =>
        url.endsWith('/event')
          ? jsonResponse({ text: 'Success', code: 0, ackId: 1 })
          : jsonResponse({ acks: { 1: false } })
      )
      const acknowledge = vi.fn()
      const settled = splunkDestination
        .openSession({ config, credentials })
        .deliver({ ...delivery(), acknowledge })
        .catch((e: unknown) => e)
      await vi.runAllTimersAsync()
      expect(await settled).toMatchObject({ message: expect.stringMatching(/did not confirm/) })
      expect(acknowledge).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails without checkpointing when an accepted response is not an HEC reply', async () => {
    network.mockResolvedValueOnce(new Response('<html>ok</html>', { status: 200 }))
    const acknowledge = vi.fn()
    await expect(
      splunkDestination.openSession({ config, credentials }).deliver({ ...delivery(), acknowledge })
    ).rejects.toThrow(/unreadable response/)
    expect(acknowledge).not.toHaveBeenCalled()
  })

  it('passes the connection test once HEC accepts the probe, without waiting for indexing', async () => {
    network.mockResolvedValueOnce(jsonResponse({ text: 'Success', code: 0, ackId: 3 }))
    await splunkDestination.test?.({ config, credentials, signal: new AbortController().signal })
    expect(network).toHaveBeenCalledTimes(1)
  })

  it('fails the run instead of retrying early when Retry-After exceeds the retry window', async () => {
    network.mockResolvedValueOnce(
      jsonResponse(
        { text: 'Server is busy', code: 9 },
        { status: 503, headers: { 'Retry-After': '120' } }
      )
    )
    await expect(
      splunkDestination.openSession({ config, credentials }).deliver(delivery())
    ).rejects.toThrow(/Retry-After exceeds the 60-second retry window/)
    expect(network).toHaveBeenCalledTimes(1)
  })

  it('refuses a host the egress policy denies at delivery time', async () => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValueOnce({
      isValid: false,
      error: 'url resolves to a private address',
    })
    await expect(
      splunkDestination.openSession({ config, credentials }).deliver(delivery())
    ).rejects.toThrow('url resolves to a private address')
    expect(network).not.toHaveBeenCalled()
  })

  it('tests the connection by sending one probe event to the configured index', async () => {
    await splunkDestination.test?.({ config, credentials, signal: new AbortController().signal })
    expect(sentEvents(0)).toEqual([
      expect.objectContaining({ index: 'sim_audit', event: { sim: 'connection-test' } }),
    ])
  })
})

describe('Splunk config', () => {
  it.each([
    ['https://splunk.example.com:8088', 'https://splunk.example.com:8088/services/collector/event'],
    [
      'https://splunk.example.com:8088/services/collector',
      'https://splunk.example.com:8088/services/collector/event',
    ],
    [
      'https://splunk.example.com/services/collector/event/',
      'https://splunk.example.com/services/collector/event',
    ],
    [
      'https://proxy.example.com/splunk/',
      'https://proxy.example.com/splunk/services/collector/event',
    ],
  ])('sends %s to %s', async (url, endpoint) => {
    await splunkDestination.openSession({ config: { url }, credentials }).deliver(delivery())
    expect(network.mock.calls[0][0]).toBe(endpoint)
  })

  it.each([
    ['a URL without a scheme', { url: 'splunk.example.com' }],
    ['a query string', { url: 'https://splunk.example.com/?token=abc' }],
    ['embedded credentials', { url: 'https://user:pass@splunk.example.com' }],
    ['an uppercase index', { url: config.url, index: 'Main' }],
    ['an index starting with an underscore', { url: config.url, index: '_internal' }],
    ['a sourcetype with spaces', { url: config.url, sourcetype: 'sim logs' }],
  ])('rejects %s', (_case, value) => {
    expect(splunkConfigSchema.safeParse(value).success).toBe(false)
  })
})
