import { createLogger } from '@sim/logger'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import {
  idempotencyServiceMock,
  idempotencyServiceMockFns,
} from '@sim/testing/mocks/idempotency-service.mock'
import {
  knowledgeSecureFetchMock,
  knowledgeSecureFetchMockFns,
} from '@sim/testing/mocks/knowledge-secure-fetch.mock'
import {
  webhooksPollingUtilsMock,
  webhooksPollingUtilsMockFns,
} from '@sim/testing/mocks/webhooks-polling-utils.mock'
import {
  webhooksProcessorMock,
  webhooksProcessorMockFns,
} from '@sim/testing/mocks/webhooks-processor.mock'
import { filterUndefined } from '@sim/utils/object'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/idempotency/service', () => idempotencyServiceMock)
vi.mock('@/lib/knowledge/documents/secure-fetch.server', () => knowledgeSecureFetchMock)
vi.mock('@/lib/webhooks/processor', () => webhooksProcessorMock)
vi.mock('@/lib/webhooks/polling/utils', () => webhooksPollingUtilsMock)

import { outlookPollingHandler } from '@/lib/webhooks/polling/outlook'
import type { PollWebhookContext } from '@/lib/webhooks/polling/types'

const {
  mockUpdateWebhookProviderConfigFromStored: mockUpdateConfig,
  mockResolveOAuthCredential,
  mockMarkWebhookFailed,
  mockMarkWebhookSuccess,
} = webhooksPollingUtilsMockFns
const mockExecuteOrSkip = idempotencyServiceMockFns.mockExecuteOrSkipInProgress
const mockProcessEvent = webhooksProcessorMockFns.mockProcessPolledWebhookEvent

function context(): PollWebhookContext {
  return {
    webhookData: {
      id: 'outlook-webhook',
      providerConfig: { lastCheckedTimestamp: new Date(Date.now() - 60_000).toISOString() },
    } as never,
    workflowData: { id: 'outlook-listener', workspaceId: 'outlook-workspace' } as never,
    requestId: 'outlook-request',
    logger: createLogger('OutlookTest'),
  }
}

describe('outlookPollingHandler admission refusal', () => {
  beforeEach(() => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    knowledgeSecureFetchMockFns.mockFetchWithRetry.mockResolvedValue(
      jsonResponse({
        value: [
          { id: 'm-first', subject: 'first', receivedDateTime: '2026-12-03T10:00:00Z' },
          { id: 'm-second', subject: 'second', receivedDateTime: '2026-12-03T10:00:30Z' },
        ],
      })
    )
  })

  it('keeps the cursor when admission capacity refuses mail after earlier mail in the batch succeeded', async () => {
    mockProcessEvent.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 429,
      code: 'EXECUTION_CONCURRENCY_LIMIT',
      retryable: true,
      error: 'Too many concurrent executions are in progress for this billing account.',
    })

    await expect(outlookPollingHandler.pollWebhook(context())).resolves.toBe('skipped')

    expect(mockProcessEvent).toHaveBeenCalledTimes(2)
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })
})

describe('outlookPollingHandler in a US Government deployment', () => {
  beforeEach(() => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mockProcessEvent.mockResolvedValue({ success: true })
    knowledgeSecureFetchMockFns.mockFetchWithRetry.mockImplementation(async (input: string) => {
      const url = new URL(input)
      if (url.origin !== 'https://dod-graph.microsoft.us' || url.pathname !== '/v1.0/me/messages') {
        return new Response('Not found', { status: 404 })
      }
      return jsonResponse({
        value: [{ id: 'm-gov', subject: 'gov', receivedDateTime: new Date().toISOString() }],
      })
    })
  })

  afterEach(() => resetEnvMock())

  it('polls the mailbox on the DoD Graph endpoint', async () => {
    setEnv({ MICROSOFT_CLOUD: 'usgov_dod' })

    await expect(outlookPollingHandler.pollWebhook(context())).resolves.toBe('success')

    expect(mockProcessEvent).toHaveBeenCalledTimes(1)
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
  })
  it('does not follow a next page link off the Graph origin', async () => {
    knowledgeSecureFetchMockFns.mockFetchWithRetry.mockResolvedValueOnce(
      jsonResponse({
        value: [{ id: 'm-only', subject: 'only', receivedDateTime: '2026-12-03T10:00:00Z' }],
        '@odata.nextLink': 'https://attacker.example/v1.0/me/messages?$skip=10',
      })
    )

    await outlookPollingHandler.pollWebhook(context())

    const requested = knowledgeSecureFetchMockFns.mockFetchWithRetry.mock.calls.map(([url]) =>
      String(url)
    )
    expect(requested.some((url) => url.startsWith('https://attacker.example'))).toBe(false)
  })
})

interface FakeEmail {
  id: string
  /** Milliseconds. Graph filters and sorts on these but returns whole seconds. */
  receivedAt: number
  internetMessageId?: string
  parentFolderId?: string
  hasAttachments?: boolean
  /** When Graph starts listing the email; defaults to when it was received. */
  listedAt?: number
}

/**
 * A mailbox behind the Graph messages endpoint: it filters, sorts, and pages as the query asks, or
 * in shorter pages, as Graph may.
 */
function serveMailbox(mailbox: FakeEmail[], longestPage = 1000) {
  knowledgeSecureFetchMockFns.mockFetchWithRetry.mockImplementation(async (input: string) => {
    const url = new URL(input)
    const folder = /^\/v1\.0\/me\/mailFolders\/(\w+)$/.exec(url.pathname)
    if (folder) return jsonResponse({ id: `id-of-${folder[1]}` })

    const filter = /^receivedDateTime (ge|gt) (\S+)$/.exec(url.searchParams.get('$filter') ?? '')
    const order = /^receivedDateTime (asc|desc)$/.exec(url.searchParams.get('$orderby') ?? '')
    if (url.pathname !== '/v1.0/me/messages' || !filter || !order) return jsonResponse({}, 400)

    const since = Date.parse(filter[2])
    const matches = mailbox
      .filter(
        ({ receivedAt, listedAt = receivedAt }) => listedAt <= Date.now() && receivedAt >= since
      )
      .filter(({ receivedAt }) => filter[1] === 'ge' || receivedAt > since)
      .sort((a, b) => (a.receivedAt - b.receivedAt) * (order[1] === 'asc' ? 1 : -1))
    const start = Number(url.searchParams.get('$skip') ?? 0)
    const end = start + Math.min(Number(url.searchParams.get('$top') ?? 10), longestPage)
    const next = new URL(url)
    next.searchParams.set('$skip', String(end))
    return jsonResponse({
      value: matches.slice(start, end).map(({ receivedAt, listedAt: _, ...email }) => ({
        ...email,
        receivedDateTime: `${new Date(receivedAt).toISOString().slice(0, 19)}Z`,
      })),
      ...(end < matches.length ? { '@odata.nextLink': next.toString() } : {}),
    })
  })
}

describe('outlookPollingHandler across polls', () => {
  const NOW = Date.parse('2026-12-18T09:00:00.400Z')
  const MINUTE = 60_000
  const DAY = 24 * 60 * MINUTE

  /** The trigger's saved config, which each poll reads and updates. */
  let saved: Record<string, unknown>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    saved = { lastCheckedTimestamp: new Date(NOW - MINUTE).toISOString() }
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mockProcessEvent.mockReset()
    mockProcessEvent.mockResolvedValue({ success: true })
    mockUpdateConfig.mockImplementation(async (_webhookId, getUpdates) => {
      saved = filterUndefined({ ...saved, ...getUpdates(saved) })
    })
  })

  afterEach(() => {
    mockExecuteOrSkip.mockReset()
    mockUpdateConfig.mockReset()
    vi.useRealTimers()
  })

  /** Polls once a minute from `NOW`, continuing from the saved config, and returns the outcomes. */
  async function poll(times: number, startAt = NOW) {
    const outcomes: string[] = []
    for (let i = 0; i < times; i++) {
      vi.setSystemTime(startAt + i * MINUTE)
      const ctx = context()
      ctx.webhookData.providerConfig = saved
      outcomes.push(await outlookPollingHandler.pollWebhook(ctx))
    }
    return outcomes
  }

  /** The emails handed to the workflow, in order. The store that drops repeats is not in play. */
  function ranEmails() {
    return mockProcessEvent.mock.calls.map(
      ([, , payload]) => (payload as { email: { id: string } }).email.id
    )
  }

  function emailsReceived(count: number, receivedAt: (index: number) => number, prefix = 'm') {
    return Array.from({ length: count }, (_, index) => ({
      id: `${prefix}-${index}`,
      receivedAt: receivedAt(index),
    }))
  }

  it('runs a backlog larger than the cap oldest first, each email once', async () => {
    saved = { lastCheckedTimestamp: new Date(NOW - 60 * MINUTE).toISOString() }
    const backlog = emailsReceived(60, (index) => NOW - 50 * MINUTE + index * 40_300)
    serveMailbox([{ id: 'already-seen', receivedAt: NOW - 62 * MINUTE }, ...backlog])

    await poll(4)

    expect(ranEmails()).toEqual(backlog.map(({ id }) => id))
    expect(saved).not.toHaveProperty('handledEmails')
  })

  it('gets through more emails from one second than the cap, then runs the next one', async () => {
    const burst = emailsReceived(130, () => NOW - 2 * MINUTE + 100)
    const after = { id: 'after', receivedAt: NOW - 30_000 }
    serveMailbox([...burst, after])

    await poll(7)

    expect(ranEmails()).toEqual([...burst.map(({ id }) => id), 'after'])
  })

  it('runs an email Graph lists late, even when a burst had already filled the poll', async () => {
    const burst = emailsReceived(30, (index) => NOW - 30_000 + index * 1000)
    const late = { id: 'late', receivedAt: NOW - 45_000, listedAt: NOW + 5_000 }
    serveMailbox([...burst, late])

    await poll(3)

    expect(ranEmails().sort()).toEqual([...burst.map(({ id }) => id), 'late'].sort())
  })

  it('runs an email once when it came in the same second the next poll reads from', async () => {
    serveMailbox([{ id: 'edge', receivedAt: NOW - MINUTE + 100 }])

    await poll(2)

    expect(ranEmails()).toEqual(['edge'])
  })

  it('loses no mail after one poll on a server whose clock runs ahead', async () => {
    const mail: FakeEmail[] = []
    serveMailbox(mail)

    await poll(1, NOW + 5 * MINUTE)
    mail.push(...emailsReceived(30, (index) => NOW + index * 15_000))
    await poll(10, NOW + MINUTE)

    expect(ranEmails()).toEqual(mail.map(({ id }) => id))
  })

  it('moves past mail outside the monitored folders', async () => {
    saved = { ...saved, folderIds: ['inbox'], folderFilterBehavior: 'INCLUDE' }
    const inbox = (id: string, receivedAt: number) => ({
      id,
      receivedAt,
      parentFolderId: 'id-of-inbox',
    })
    const sent = emailsReceived(450, (index) => NOW - 80_000 + index * 100, 'sent').map(
      (email) => ({ ...email, parentFolderId: 'id-of-sentitems' })
    )
    serveMailbox([inbox('first', NOW - 85_000), ...sent, inbox('last', NOW - 10_000)])

    await poll(3)

    expect(ranEmails()).toEqual(['first', 'last'])
  })

  it('retries a failed email once, without holding back the mail behind it', async () => {
    const burst = emailsReceived(30, (index) => NOW - 10_000 + index)
    const failing = burst.slice(0, 25).map(({ id }) => id)
    serveMailbox(burst)
    mockProcessEvent.mockImplementation(async (_webhook, _workflow, payload) =>
      failing.includes((payload as { email: { id: string } }).email.id)
        ? { success: false, statusCode: 500, error: 'failed' }
        : { success: true }
    )

    await expect(poll(4)).resolves.toEqual(['failure', 'failure', 'success', 'success'])

    expect(ranEmails()).toEqual([...failing, ...failing, ...burst.slice(25).map(({ id }) => id)])
  })

  it('resumes at the email a usage limit refused, however long the refusal lasted', async () => {
    const mail = emailsReceived(5, (index) => NOW - 20_000 + index)
    serveMailbox(mail)
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({
        success: false,
        statusCode: 402,
        code: 'USAGE_LIMIT_EXCEEDED',
        error: 'Usage limit reached.',
      })

    await expect(poll(1)).resolves.toEqual(['skipped'])
    // Clears the failure count and backoff, as any poll that reached the mailbox does.
    expect(mockMarkWebhookSuccess).toHaveBeenCalledTimes(1)
    await poll(2, NOW + 5 * DAY)

    expect(ranEmails()).toEqual(['m-0', 'm-1', 'm-2', 'm-2', 'm-3', 'm-4'])
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
  })

  it('runs only the last week of mail after a longer pause', async () => {
    saved = { lastCheckedTimestamp: new Date(NOW - 30 * DAY).toISOString() }
    const daily = emailsReceived(30, (index) => NOW - 30 * DAY + index * DAY + MINUTE)
    serveMailbox(daily)

    await poll(2)

    expect(ranEmails()).toEqual(daily.slice(-7).map(({ id }) => id))
  })

  it('runs each email once when the workflow moves them, which changes their IDs', async () => {
    const mail: FakeEmail[] = [
      ...emailsReceived(30, () => NOW - 90_400),
      { id: 'after', receivedAt: NOW - 30_000 },
    ].map((email) => ({ ...email, internetMessageId: `<${email.id}@example.com>` }))
    const ids = mail.map(({ id }) => id)
    serveMailbox(mail)
    mockProcessEvent.mockImplementation(async (_webhook, _workflow, payload) => {
      const moved = mail.find(({ id }) => id === (payload as { email: { id: string } }).email.id)
      if (moved) moved.id += '-moved'
      return { success: true }
    })

    await poll(5)

    expect(ranEmails()).toEqual(ids)
  })

  it('stops rerunning moved emails that have no Message-ID, and runs later mail', async () => {
    saved = { ...saved, maxEmailsPerPoll: 200 }
    const burst: FakeEmail[] = emailsReceived(250, () => NOW - 90_400)
    serveMailbox([...burst, { id: 'after', receivedAt: NOW - 30_000 }])
    mockProcessEvent.mockImplementation(async (_webhook, _workflow, payload) => {
      const moved = burst.find(({ id }) => id === (payload as { email: { id: string } }).email.id)
      if (moved) moved.id += '-moved'
      return { success: true }
    })

    await poll(10)

    expect(ranEmails()).toHaveLength(1001)
    expect(ranEmails().at(-1)).toBe('after')
  })

  it('still runs an email left behind when the saved state is full', async () => {
    const handled = Array.from({ length: 1000 }, (_, index) => [
      `handled-${index}`,
      NOW - 90_400 + (index % 2) * 1000,
    ])
    saved = {
      lastCheckedTimestamp: new Date(NOW - 30_400).toISOString(),
      handledEmails: Object.fromEntries(handled),
    }
    serveMailbox([{ id: 'left-behind', receivedAt: NOW - 90_400 }])

    await poll(1)

    expect(ranEmails()).toEqual(['left-behind'])
  })

  it('runs the delivered copy of an email whose sent copy it has already read', async () => {
    saved = { ...saved, folderIds: ['inbox'], folderFilterBehavior: 'INCLUDE' }
    const toSelf = { receivedAt: NOW - 20_000, internetMessageId: '<to-self@example.com>' }
    serveMailbox([
      { ...toSelf, id: 'sent-copy', parentFolderId: 'id-of-sentitems' },
      { ...toSelf, id: 'delivered', parentFolderId: 'id-of-inbox', listedAt: NOW + 5_000 },
    ])

    await poll(2)

    expect(ranEmails()).toEqual(['delivered'])
  })

  it('runs an email without its attachments when they take too long, before its claim can lapse', async () => {
    saved = { ...saved, includeAttachments: true }
    serveMailbox([{ id: 'heavy', receivedAt: NOW - 10_000, hasAttachments: true }])
    const { mockFetchWithRetry } = knowledgeSecureFetchMockFns
    const serveMessages = mockFetchWithRetry.getMockImplementation()
    const download = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(download.signal)
    mockFetchWithRetry.mockImplementation((url: string, init?: RequestInit) => {
      if (!url.includes('/attachments')) return serveMessages?.(url, init)
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        download.abort()
      })
    })

    await poll(1)

    expect(mockProcessEvent.mock.calls.map(([, , payload]) => payload)).toEqual([
      expect.objectContaining({ email: expect.objectContaining({ id: 'heavy', attachments: [] }) }),
    ])
    expect(timeout.mock.calls[0][0]).toBeLessThan(60 * MINUTE)
  })

  it('keeps an email another poll has not finished, without losing mail or growing its state', async () => {
    saved = { ...saved, maxEmailsPerPoll: 200 }
    const claimedUntil = NOW + 60 * MINUTE
    const mail = emailsReceived(1200, (index) => NOW - 30_000 + index * 1000)
    serveMailbox(mail)
    mockExecuteOrSkip.mockImplementation(async (_provider, key, operation) =>
      key === 'outlook-webhook:m-0' && Date.now() < claimedUntil
        ? { outcome: 'in-progress' }
        : { outcome: 'resolved', result: await operation() }
    )

    await poll(60)

    expect(ranEmails()).not.toContain('m-0')
    expect(ranEmails().length).toBeGreaterThan(900)
    expect(Object.keys(saved.handledEmails ?? {}).length).toBeLessThanOrEqual(1000)

    await poll(5, claimedUntil)

    expect(ranEmails().sort()).toEqual(mail.map(({ id }) => id).sort())
  })

  it('catches up after holding an email behind more pages than one poll reads', async () => {
    saved = { ...saved, maxEmailsPerPoll: 200 }
    const claimedUntil = NOW + 60 * MINUTE
    const mail = emailsReceived(900, (index) => NOW - 30_000 + index * 1000)
    serveMailbox(mail, 5)
    mockExecuteOrSkip.mockImplementation(async (_provider, key, operation) =>
      key === 'outlook-webhook:m-0' && Date.now() < claimedUntil
        ? { outcome: 'in-progress' }
        : { outcome: 'resolved', result: await operation() }
    )

    await poll(60)
    expect(ranEmails()).not.toContain('m-0')
    await poll(10, claimedUntil)

    expect(ranEmails().sort()).toEqual(mail.map(({ id }) => id).sort())
  })

  it('keeps the progress later polls made while it was still handing over a slow email', async () => {
    const claims = new Map<string, 'in-progress' | 'completed'>()
    mockExecuteOrSkip.mockImplementation(async (_provider, key, operation) => {
      if (claims.get(key) === 'in-progress') return { outcome: 'in-progress' }
      if (claims.get(key) === 'completed') return { outcome: 'resolved', result: undefined }
      claims.set(key, 'in-progress')
      const result = await operation()
      claims.set(key, 'completed')
      return { outcome: 'resolved', result }
    })
    const mail: FakeEmail[] = emailsReceived(60, (index) => NOW - 50_000 + index * 3000).map(
      (email) => ({ ...email, internetMessageId: `<${email.id}@example.com>` })
    )
    const ids = mail.map(({ id }) => id)
    serveMailbox(mail)
    const handover = createDeferred<{ success: boolean }>()
    mockProcessEvent.mockImplementation(async (_webhook, _workflow, payload) => {
      const moved = mail.find(({ id }) => id === (payload as { email: { id: string } }).email.id)
      if (moved) moved.id += '-moved'
      return { success: true }
    })

    await poll(1, NOW - 40_000)
    mockProcessEvent.mockImplementationOnce(() => handover.promise)
    const slowPoll = poll(1)
    await vi.waitFor(() => expect(ranEmails()).toEqual(ids.slice(0, 5)))
    await poll(4, NOW + 3 * MINUTE)
    handover.resolve({ success: true })
    await slowPoll
    await poll(2, NOW + 8 * MINUTE)

    expect(ranEmails()).toEqual(ids)
    expect(saved).not.toHaveProperty('handledEmails')
  })
})
