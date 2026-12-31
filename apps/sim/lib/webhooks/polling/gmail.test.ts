import { createLogger } from '@sim/logger'
import { jsonResponse } from '@sim/testing/helpers/http'
import { idempotencyServiceMock } from '@sim/testing/mocks/idempotency-service.mock'
import {
  webhooksPollingUtilsMock,
  webhooksPollingUtilsMockFns,
} from '@sim/testing/mocks/webhooks-polling-utils.mock'
import {
  webhooksProcessorMock,
  webhooksProcessorMockFns,
} from '@sim/testing/mocks/webhooks-processor.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OutboundRoutingError } from '@/lib/core/network/routing'

vi.mock('@/lib/core/idempotency/service', () => idempotencyServiceMock)

vi.mock('@/lib/webhooks/processor', () => webhooksProcessorMock)

vi.mock('@/lib/webhooks/polling/utils', () => webhooksPollingUtilsMock)

import { gmailPollingHandler } from '@/lib/webhooks/polling/gmail'
import type {
  PollWebhookContext,
  WebhookRecord,
  WorkflowRecord,
} from '@/lib/webhooks/polling/types'

const {
  mockUpdateWebhookProviderConfig: mockUpdateConfig,
  mockResolveOAuthCredential,
  mockMarkWebhookFailed,
  mockRecordPollSourceFailure,
} = webhooksPollingUtilsMockFns
const mockProcessEvent = webhooksProcessorMockFns.mockProcessPolledWebhookEvent

const EXPIRED_HISTORY_ID = '30000'

const WORKFLOW: WorkflowRecord = {
  id: 'gmail-listener',
  userId: 'gmail-owner',
  ownerIsStandIn: false,
  workspaceId: 'gmail-workspace',
  folderId: null,
  sortOrder: 0,
  name: 'Gmail listener',
  description: null,
  lastSynced: new Date('2026-10-01T00:00:00.000Z'),
  createdAt: new Date('2026-10-01T00:00:00.000Z'),
  updatedAt: new Date('2026-10-01T00:00:00.000Z'),
  isDeployed: true,
  deployedAt: new Date('2026-10-01T00:00:00.000Z'),
  isPublicApi: false,
  locked: false,
  forkSyncExcluded: false,
  runCount: 0,
  lastRunAt: null,
  variables: {},
  archivedAt: null,
}

interface MailboxState {
  profileHistoryId: string
  inboxMessages: { id: string; historyId: string }[]
}

function context(providerConfig: Record<string, unknown>): PollWebhookContext {
  const webhookData: WebhookRecord = {
    id: 'gmail-webhook',
    workflowId: 'gmail-listener',
    deploymentVersionId: null,
    registrationStatus: null,
    registrationGeneration: null,
    configFingerprint: null,
    preparedAt: null,
    blockId: null,
    path: 'gmail-listener',
    routingKey: null,
    provider: 'gmail',
    providerConfig: {
      labelIds: ['INBOX'],
      labelFilterBehavior: 'INCLUDE',
      markAsRead: false,
      lastCheckedTimestamp: new Date(Date.now() - 60_000).toISOString(),
      ...providerConfig,
    },
    isActive: true,
    failedCount: 0,
    lastFailedAt: null,
    archivedAt: null,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
  }
  return {
    webhookData,
    workflowData: WORKFLOW,
    requestId: 'gmail-request',
    logger: createLogger('GmailTest'),
  }
}

/**
 * A Gmail mailbox whose history records older than the stored cursor have aged out:
 * `history.list` answers 404 for that cursor, as the Gmail sync guide documents.
 */
function mailboxWithExpiredHistory(state: MailboxState) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input.toString())
    if (url.pathname.endsWith('/users/me/history')) {
      return jsonResponse(
        { error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } },
        404
      )
    }
    if (url.pathname.endsWith('/users/me/profile')) {
      return jsonResponse({ historyId: state.profileHistoryId })
    }
    if (url.pathname.endsWith('/users/me/messages')) {
      const limit = Number(url.searchParams.get('maxResults') ?? 100)
      return jsonResponse(
        state.inboxMessages.length
          ? {
              messages: state.inboxMessages.slice(0, limit).map(({ id }) => ({ id, threadId: id })),
            }
          : { resultSizeEstimate: 0 }
      )
    }
    const message = state.inboxMessages.find((m) => url.pathname.endsWith(`/messages/${m.id}`))
    if (message) {
      return jsonResponse({
        id: message.id,
        threadId: message.id,
        historyId: message.historyId,
        labelIds: ['INBOX'],
        payload: { headers: [{ name: 'Subject', value: 'hello' }] },
      })
    }
    return new Response('unexpected request', { status: 500 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/**
 * A Gmail mailbox whose history records each add one message, or several, oldest first.
 * `history.list` returns the records after `startHistoryId`, in pages of two, as the Gmail API
 * documents.
 */
function mailboxWithHistory(
  records: { id: string; messageId: string | string[] }[],
  intercept: (url: URL) => Response | undefined = () => undefined
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input.toString())
      const intercepted = intercept(url)
      if (intercepted) return intercepted
      if (url.pathname.endsWith('/users/me/history')) {
        const after = Number(url.searchParams.get('startHistoryId'))
        const start = Number(url.searchParams.get('pageToken') ?? 0)
        const pending = records.filter((record) => Number(record.id) > after)
        return jsonResponse({
          historyId: '900',
          history: pending.slice(start, start + 2).map(({ id, messageId }) => ({
            id,
            messagesAdded: [messageId].flat().map((added) => ({ message: { id: added } })),
          })),
          ...(start + 2 < pending.length ? { nextPageToken: String(start + 2) } : {}),
        })
      }
      const id = url.pathname.split('/').at(-1)
      return jsonResponse({ id, threadId: id, historyId: '900', labelIds: ['INBOX'] })
    })
  )
}

/** The message IDs handed to workflows, in order. */
function deliveredMessageIds() {
  return mockProcessEvent.mock.calls.map(
    ([, , payload]) => (payload as { email: { id: string } }).email.id
  )
}

function persistedHistoryIds() {
  return mockUpdateConfig.mock.calls.map(
    ([, updates]) => (updates as { historyId?: string }).historyId
  )
}

describe('gmailPollingHandler history cursor', () => {
  beforeEach(() => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mockProcessEvent.mockResolvedValue({ success: true })
  })

  it('drops a cursor the quiet mailbox cannot replace instead of re-saving the expired one', async () => {
    mailboxWithExpiredHistory({
      profileHistoryId: EXPIRED_HISTORY_ID,
      inboxMessages: [],
    })

    await expect(
      gmailPollingHandler.pollWebhook(context({ historyId: EXPIRED_HISTORY_ID }))
    ).resolves.toBe('success')

    expect(mockUpdateConfig).toHaveBeenCalledTimes(1)
    const [, updates] = mockUpdateConfig.mock.calls[0]
    expect(updates).toHaveProperty('historyId', undefined)
  })

  it('resumes from the newest searched message when the full sync finds mail', async () => {
    mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [{ id: 'm-new', historyId: '40050' }],
    })

    await expect(
      gmailPollingHandler.pollWebhook(context({ historyId: EXPIRED_HISTORY_ID }))
    ).resolves.toBe('success')

    expect(mockProcessEvent).toHaveBeenCalledTimes(1)
    expect(persistedHistoryIds()).toEqual(['40050'])
  })

  it('resumes from the mailbox cursor when activity moved it past the expired one', async () => {
    mailboxWithExpiredHistory({ profileHistoryId: '40100', inboxMessages: [] })

    await expect(
      gmailPollingHandler.pollWebhook(context({ historyId: EXPIRED_HISTORY_ID }))
    ).resolves.toBe('success')

    expect(persistedHistoryIds()).toEqual(['40100'])
  })

  it('leaves the stored cursor untouched when a search-mode poll finds no mail', async () => {
    mailboxWithExpiredHistory({ profileHistoryId: '40100', inboxMessages: [] })

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('success')

    expect(mockUpdateConfig).toHaveBeenCalledTimes(1)
    const [, updates] = mockUpdateConfig.mock.calls[0]
    expect(updates).not.toHaveProperty('historyId')
  })
})

describe('gmailPollingHandler backlog', () => {
  /** Message IDs sort opposite to arrival, so only history order delivers them oldest first. */
  const BACKLOG = [
    { id: '101', messageId: 'm-e' },
    { id: '102', messageId: 'm-d' },
    { id: '103', messageId: 'm-c' },
    { id: '104', messageId: 'm-b' },
    { id: '105', messageId: 'm-a' },
  ]

  beforeEach(() => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mockProcessEvent.mockResolvedValue({ success: true })
  })

  it('delivers a backlog larger than the per-poll cap oldest first across polls', async () => {
    mailboxWithHistory(BACKLOG)

    let historyId: string | undefined = '100'
    for (let poll = 0; poll < 2; poll++) {
      await gmailPollingHandler.pollWebhook(context({ historyId, maxEmailsPerPoll: 3 }))
      historyId = persistedHistoryIds().at(-1)
    }

    expect(deliveredMessageIds()).toEqual(['m-e', 'm-d', 'm-c', 'm-b', 'm-a'])
    expect(persistedHistoryIds()).toEqual(['103', '900'])
  })

  it('resumes at the email a usage limit refused after earlier mail succeeded', async () => {
    mailboxWithHistory(BACKLOG)
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({
        success: false,
        statusCode: 402,
        code: 'USAGE_LIMIT_EXCEEDED',
        error: 'Usage limit reached.',
      })

    await expect(gmailPollingHandler.pollWebhook(context({ historyId: '100' }))).resolves.toBe(
      'skipped'
    )

    expect(deliveredMessageIds()).toEqual(['m-e', 'm-d', 'm-c'])
    expect(persistedHistoryIds()).toEqual(['102'])
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
  })

  it('never runs an email again when a usage limit refuses a later email in the same history record', async () => {
    mailboxWithHistory([{ id: '101', messageId: ['m-a', 'm-b'] }])
    mockProcessEvent.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 402,
      code: 'USAGE_LIMIT_EXCEEDED',
      error: 'Usage limit reached.',
    })
    const lastCheckedTimestamp = new Date(Date.now() - 60_000).toISOString()

    await expect(
      gmailPollingHandler.pollWebhook(context({ historyId: '100', lastCheckedTimestamp }))
    ).resolves.toBe('skipped')
    const [, held] = mockUpdateConfig.mock.calls[0]
    expect(held).toEqual({
      historyId: '100',
      partialRecord: { historyId: '100', deliveredIds: ['m-a'] },
    })

    await expect(
      gmailPollingHandler.pollWebhook(context({ ...(held as object), lastCheckedTimestamp }))
    ).resolves.toBe('success')

    expect(deliveredMessageIds()).toEqual(['m-a', 'm-b', 'm-b'])
    const [, resumed] = mockUpdateConfig.mock.calls[1]
    expect(resumed).toMatchObject({ historyId: '900', partialRecord: undefined })
  })

  it('keeps every delivered email when usage limits refuse the same history record twice', async () => {
    mailboxWithHistory([{ id: '101', messageId: ['m-a', 'm-b', 'm-c'] }])
    const refusal = {
      success: false,
      statusCode: 402,
      code: 'USAGE_LIMIT_EXCEEDED',
      error: 'Usage limit reached.',
    }
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce(refusal)
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce(refusal)

    await gmailPollingHandler.pollWebhook(context({ historyId: '100' }))
    const [, first] = mockUpdateConfig.mock.calls[0]
    await gmailPollingHandler.pollWebhook(context(first as Record<string, unknown>))

    const [, second] = mockUpdateConfig.mock.calls[1]
    expect(second).toEqual({
      historyId: '100',
      partialRecord: { historyId: '100', deliveredIds: ['m-a', 'm-b'] },
    })
  })

  it('recovers a held backlog after the history expires without rerunning delivered emails', async () => {
    const fetchMock = mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [
        { id: 'm-refused', historyId: '40060' },
        { id: 'm-delivered', historyId: '40050' },
      ],
    })
    const lastCheckedTimestamp = new Date(Date.now() - 10 * 24 * 60 * 60_000).toISOString()

    await gmailPollingHandler.pollWebhook(
      context({
        historyId: EXPIRED_HISTORY_ID,
        lastCheckedTimestamp,
        partialRecord: { historyId: EXPIRED_HISTORY_ID, deliveredIds: ['m-delivered'] },
      })
    )

    expect(deliveredMessageIds()).toEqual(['m-refused'])
    const search = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((url) => url.pathname.endsWith('/users/me/messages'))
    const cutoff = Math.floor((Date.parse(lastCheckedTimestamp) - 180_000) / 1000)
    expect(search?.searchParams.get('q')).toContain(`after:${cutoff}`)
  })

  it('keeps earlier delivered emails when a later refusal moves the held cursor', async () => {
    mailboxWithHistory([
      { id: '101', messageId: ['m-a', 'm-b'] },
      { id: '102', messageId: 'm-c' },
    ])
    mockProcessEvent.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 402,
      code: 'USAGE_LIMIT_EXCEEDED',
      error: 'Usage limit reached.',
    })

    await gmailPollingHandler.pollWebhook(
      context({
        historyId: '100',
        partialRecord: { historyId: '100', deliveredIds: ['m-a'] },
      })
    )

    expect(deliveredMessageIds()).toEqual(['m-b', 'm-c'])
    const [, held] = mockUpdateConfig.mock.calls[0]
    expect(held).toEqual({
      historyId: '101',
      partialRecord: { historyId: '101', deliveredIds: ['m-a', 'm-b'] },
    })
  })

  it('recovers new mail even when the search lists delivered emails first', async () => {
    mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [
        { id: 'm-delivered', historyId: '40050' },
        { id: 'm-refused', historyId: '40060' },
      ],
    })

    await gmailPollingHandler.pollWebhook(
      context({
        historyId: EXPIRED_HISTORY_ID,
        maxEmailsPerPoll: 1,
        partialRecord: { historyId: EXPIRED_HISTORY_ID, deliveredIds: ['m-delivered'] },
      })
    )

    expect(deliveredMessageIds()).toEqual(['m-refused'])
  })

  it('never asks Gmail for more search results than one page allows', async () => {
    const fetchMock = mailboxWithExpiredHistory({ profileHistoryId: '40100', inboxMessages: [] })
    const deliveredIds = Array.from({ length: 600 }, (_, index) => `m-${index}`)

    await gmailPollingHandler.pollWebhook(
      context({
        historyId: EXPIRED_HISTORY_ID,
        partialRecord: { historyId: EXPIRED_HISTORY_ID, deliveredIds },
      })
    )

    const search = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((url) => url.pathname.endsWith('/users/me/messages'))
    expect(search?.searchParams.get('maxResults')).toBe('500')
  })

  it('keeps its place when Gmail fails to list history', async () => {
    mailboxWithHistory(BACKLOG, (url) =>
      url.pathname.endsWith('/users/me/history') ? jsonResponse({}, 503) : undefined
    )

    await expect(gmailPollingHandler.pollWebhook(context({ historyId: '100' }))).resolves.toBe(
      'failure'
    )

    expect(mockRecordPollSourceFailure).toHaveBeenCalledTimes(1)
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })

  it('delivers an email whose first download hit a temporary Gmail error', async () => {
    let failures = 0
    mailboxWithHistory(BACKLOG.slice(0, 1), (url) =>
      url.pathname.endsWith('/messages/m-e') && failures++ === 0 ? jsonResponse({}, 503) : undefined
    )

    vi.useFakeTimers()
    try {
      const poll = gmailPollingHandler.pollWebhook(context({ historyId: '100' }))
      for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1_000)
      await poll
    } finally {
      vi.useRealTimers()
    }

    expect(deliveredMessageIds()).toEqual(['m-e'])
  })
})

describe('gmailPollingHandler egress outage', () => {
  it('skips the poll without counting a failure when the egress route is down', async () => {
    mockResolveOAuthCredential.mockRejectedValue(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('skipped')

    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
  })

  it('leaves the mail for a later poll without counting a failure when the route drops mid-batch', async () => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [{ id: 'm-new', historyId: '40050' }],
    })
    mockProcessEvent.mockRejectedValue(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('skipped')

    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })

  it('keeps the cursor when the route drops after earlier mail in the batch succeeded', async () => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [
        { id: 'm-first', historyId: '40040' },
        { id: 'm-second', historyId: '40050' },
      ],
    })
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('skipped')

    expect(mockProcessEvent).toHaveBeenCalledTimes(2)
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })

  it('delivers a message once even when marking it read hits an outage', async () => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mockProcessEvent.mockResolvedValue({ success: true })
    const fetchMock = mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [{ id: 'm-new', historyId: '40050' }],
    })
    const mailbox = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input.toString())
      if (url.pathname.endsWith('/modify')) throw new OutboundRoutingError('GATEWAY_UNAVAILABLE')
      return mailbox ? mailbox(input) : jsonResponse({})
    })

    await expect(gmailPollingHandler.pollWebhook(context({ markAsRead: true }))).resolves.toBe(
      'success'
    )

    expect(mockProcessEvent).toHaveBeenCalledTimes(1)
    expect(mockUpdateConfig).toHaveBeenCalled()
  })

  it('keeps the history cursor when the route drops while fetching message details', async () => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : input.toString())
        if (url.pathname.endsWith('/users/me/history')) {
          return jsonResponse({
            historyId: '40100',
            history: [{ messagesAdded: [{ message: { id: 'm-new' } }] }],
          })
        }
        throw new OutboundRoutingError('GATEWAY_UNAVAILABLE')
      })
    )

    await expect(
      gmailPollingHandler.pollWebhook(context({ historyId: EXPIRED_HISTORY_ID }))
    ).resolves.toBe('skipped')

    expect(mockProcessEvent).not.toHaveBeenCalled()
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })

  it('leaves mail for a later poll instead of emitting it without attachments when the route drops', async () => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : input.toString())
        if (url.pathname.includes('/attachments/')) {
          throw new OutboundRoutingError('GATEWAY_UNAVAILABLE')
        }
        if (url.pathname.endsWith('/users/me/messages')) {
          return jsonResponse({ messages: [{ id: 'm-new', threadId: 'm-new' }] })
        }
        return jsonResponse({
          id: 'm-new',
          threadId: 'm-new',
          historyId: '40050',
          labelIds: ['INBOX'],
          payload: {
            headers: [{ name: 'Subject', value: 'invoice' }],
            parts: [{ filename: 'invoice.pdf', body: { attachmentId: 'att-1', size: 10 } }],
          },
        })
      })
    )

    await expect(
      gmailPollingHandler.pollWebhook(context({ includeAttachments: true }))
    ).resolves.toBe('skipped')

    expect(mockProcessEvent).not.toHaveBeenCalled()
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })
})

describe('gmailPollingHandler slow attachments', () => {
  it('delivers an email without its attachments when they take too long to download', async () => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mockProcessEvent.mockResolvedValue({ success: true })
    const download = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(download.signal)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input.toString()
        if (url.includes('/history')) {
          return jsonResponse({
            historyId: '900',
            history: [{ id: '101', messagesAdded: [{ message: { id: 'm-heavy' } }] }],
          })
        }
        if (!url.includes('/attachments/')) {
          return jsonResponse({
            id: 'm-heavy',
            threadId: 'm-heavy',
            labelIds: ['INBOX'],
            payload: { filename: 'report.pdf', body: { attachmentId: 'a-1', size: 10 } },
          })
        }
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
          download.abort()
        })
      })
    )

    await gmailPollingHandler.pollWebhook(context({ historyId: '100', includeAttachments: true }))

    expect(mockProcessEvent.mock.calls.map(([, , payload]) => payload)).toEqual([
      expect.objectContaining({
        email: expect.objectContaining({ id: 'm-heavy', hasAttachments: true, attachments: [] }),
      }),
    ])
    const claimMs = 60 * 60_000
    expect(Math.max(...timeout.mock.calls.map(([ms]) => ms))).toBeLessThan(claimMs)
  })
})

describe('gmailPollingHandler admission refusal', () => {
  beforeEach(() => {
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    mailboxWithExpiredHistory({
      profileHistoryId: '40100',
      inboxMessages: [
        { id: 'm-first', historyId: '40040' },
        { id: 'm-second', historyId: '40050' },
      ],
    })
  })

  it('keeps the cursor when admission capacity refuses mail after earlier mail in the batch succeeded', async () => {
    mockProcessEvent.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 429,
      code: 'EXECUTION_CONCURRENCY_LIMIT',
      retryable: true,
      error: 'Too many concurrent executions are in progress for this billing account.',
    })

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('skipped')

    expect(mockProcessEvent).toHaveBeenCalledTimes(2)
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockUpdateConfig).not.toHaveBeenCalled()
  })

  it('in search mode, moves past a usage-limit refusal after earlier mail succeeded, so that mail cannot run twice once its duplicate check lapses', async () => {
    mockProcessEvent.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 402,
      code: 'USAGE_LIMIT_EXCEEDED',
      error: 'Usage limit reached.',
    })

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('success')

    expect(mockUpdateConfig).toHaveBeenCalledTimes(1)
  })
})

describe('gmailPollingHandler source failure', () => {
  it('backs off a poll Gmail could not answer instead of counting every tick toward the auto-disable', async () => {
    const outage = new Error('Gmail API error: 503 Service Unavailable')
    mockResolveOAuthCredential.mockResolvedValue('access-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw outage
      })
    )

    await expect(gmailPollingHandler.pollWebhook(context({}))).resolves.toBe('failure')

    expect(mockRecordPollSourceFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'gmail-webhook' }),
      expect.any(Number),
      outage,
      expect.any(String),
      expect.anything()
    )
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
  })
})
