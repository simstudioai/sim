import { dbChainMockFns } from '@sim/testing'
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

const {
  mockCreateSecureImapClient,
  mockHasImapEnvironmentReferences,
  mockLogger,
  mockResolveImapConnectionForActor,
} = vi.hoisted(() => ({
  mockCreateSecureImapClient: vi.fn(),
  mockHasImapEnvironmentReferences: vi.fn(),
  mockLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  mockResolveImapConnectionForActor: vi.fn(),
}))

vi.mock('@/lib/core/idempotency/service', () => idempotencyServiceMock)

vi.mock('@/lib/imap/connection.server', () => ({
  createSecureImapClient: mockCreateSecureImapClient,
  hasImapEnvironmentReferences: mockHasImapEnvironmentReferences,
  normalizeLiteralImapConnection: vi.fn(),
  resolveImapConnectionForActor: mockResolveImapConnectionForActor,
}))

vi.mock('@/lib/webhooks/polling/utils', () => webhooksPollingUtilsMock)

vi.mock('@/lib/webhooks/processor', () => webhooksProcessorMock)

import { imapPollingHandler } from '@/lib/webhooks/polling/imap'

const mockDbSelect = dbChainMockFns.select
const { mockMarkWebhookFailed } = webhooksPollingUtilsMockFns

describe('IMAP runtime polling policy', () => {
  beforeEach(() => {
    mockHasImapEnvironmentReferences.mockReturnValue(true)
  })

  it('fails closed before resolution, DNS, or ImapFlow when referenced auth has no deployment actor', async () => {
    const result = await imapPollingHandler.pollWebhook({
      webhookData: {
        id: 'webhook-1',
        deploymentVersionId: null,
        providerConfig: {
          host: '{{IMAP_HOST}}',
          username: 'literal-user',
          password: 'literal-password',
        },
      } as never,
      workflowData: { id: 'workflow-1', workspaceId: 'workspace-1' } as never,
      requestId: 'request-1',
      logger: mockLogger as never,
    })

    expect(result).toBe('failure')
    expect(mockMarkWebhookFailed).toHaveBeenCalledWith('webhook-1', mockLogger)
    expect(mockDbSelect).not.toHaveBeenCalled()
    expect(mockResolveImapConnectionForActor).not.toHaveBeenCalled()
    expect(mockCreateSecureImapClient).not.toHaveBeenCalled()

    const logged = JSON.stringify(mockLogger.error.mock.calls)
    expect(logged).not.toContain('literal-user')
    expect(logged).not.toContain('literal-password')
    expect(logged).not.toContain('Referenced IMAP authentication requires redeployment')
  })

  it('uses the deployment actor and canonical workflow workspace for each referenced poll', async () => {
    const mockLimit = vi.fn().mockResolvedValue([{ createdBy: 'deployment-actor' }])
    const mockWhere = vi.fn().mockReturnValue({ limit: mockLimit })
    const mockFrom = vi.fn().mockReturnValue({ where: mockWhere })
    mockDbSelect.mockReturnValue({ from: mockFrom })
    mockResolveImapConnectionForActor.mockResolvedValue({
      host: 'imap.example.com',
      port: 993,
      secure: true,
      username: 'resolved-user',
      password: 'resolved-password',
    })
    mockCreateSecureImapClient.mockRejectedValue(new Error('connection unavailable'))

    const result = await imapPollingHandler.pollWebhook({
      webhookData: {
        id: 'webhook-1',
        deploymentVersionId: 'deployment-1',
        providerConfig: {
          host: '{{IMAP_HOST}}',
          username: '{{IMAP_USERNAME}}',
          password: '{{IMAP_PASSWORD}}',
        },
      } as never,
      workflowData: { id: 'workflow-1', workspaceId: 'canonical-workspace' } as never,
      requestId: 'request-1',
      logger: mockLogger as never,
    })

    expect(result).toBe('failure')
    expect(mockResolveImapConnectionForActor).toHaveBeenCalledWith({
      connection: expect.objectContaining({ password: '{{IMAP_PASSWORD}}' }),
      actorUserId: 'deployment-actor',
      workspaceId: 'canonical-workspace',
    })
    expect(mockCreateSecureImapClient).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'resolved-user', password: 'resolved-password' })
    )
    expect(mockMarkWebhookFailed).toHaveBeenCalledWith('webhook-1', mockLogger)
  })
})

describe('IMAP admission refusal', () => {
  const { mockUpdateWebhookProviderConfig, mockMarkWebhookSuccess } = webhooksPollingUtilsMockFns
  const mockProcessEvent = webhooksProcessorMockFns.mockProcessPolledWebhookEvent

  /** Mailboxes holding new messages, served by the client `createSecureImapClient` returns. */
  function mailboxesWith(uidsByMailbox: Record<string, number[]>) {
    let open = ''
    mockHasImapEnvironmentReferences.mockReturnValue(false)
    mockCreateSecureImapClient.mockResolvedValue({
      connect: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
      mailboxOpen: vi.fn(async (path: string) => {
        open = path
        return { uidValidity: 7 }
      }),
      search: vi.fn(async () => uidsByMailbox[open]),
      fetch: async function* () {
        for (const uid of uidsByMailbox[open]) {
          yield { uid, envelope: { subject: `message ${uid}` }, bodyStructure: {} }
        }
      },
    })
  }

  const mailboxWith = (uids: number[]) => mailboxesWith({ INBOX: uids })

  const usageLimitRefusal = {
    success: false,
    statusCode: 402,
    code: 'USAGE_LIMIT_EXCEEDED',
    error: 'Usage limit reached.',
  }

  function poll(providerConfig: Record<string, unknown>) {
    return imapPollingHandler.pollWebhook({
      webhookData: {
        id: 'webhook-1',
        providerConfig: {
          host: 'imap.example.com',
          username: 'user',
          password: 'secret',
          ...providerConfig,
        },
      } as never,
      workflowData: { id: 'workflow-1', workspaceId: 'workspace-1' } as never,
      requestId: 'request-1',
      logger: mockLogger as never,
    })
  }

  it('keeps the UIDs when admission capacity refuses mail after earlier mail in the batch succeeded', async () => {
    mailboxWith([41, 42])
    mockProcessEvent.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 429,
      code: 'EXECUTION_CONCURRENCY_LIMIT',
      retryable: true,
      error: 'Too many concurrent executions are in progress for this billing account.',
    })

    const result = await imapPollingHandler.pollWebhook({
      webhookData: {
        id: 'webhook-1',
        providerConfig: {
          host: 'imap.example.com',
          username: 'user',
          password: 'secret',
          lastProcessedUidByMailbox: { INBOX: 40 },
        },
      } as never,
      workflowData: { id: 'workflow-1', workspaceId: 'workspace-1' } as never,
      requestId: 'request-1',
      logger: mockLogger as never,
    })

    expect(result).toBe('skipped')
    expect(mockProcessEvent).toHaveBeenCalledTimes(2)
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockUpdateWebhookProviderConfig).not.toHaveBeenCalled()
  })
  it('saves the UIDs up to the email a usage-limit refusal stopped at, after earlier mail succeeded', async () => {
    const lastCheckedTimestamp = '2026-12-01T00:00:00.000Z'
    mailboxWith([41, 42, 43])
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce(usageLimitRefusal)

    const result = await poll({ lastProcessedUidByMailbox: { INBOX: 40 }, lastCheckedTimestamp })

    expect(result).toBe('skipped')
    expect(mockProcessEvent).toHaveBeenCalledTimes(2)
    expect(mockMarkWebhookFailed).not.toHaveBeenCalled()
    expect(mockMarkWebhookSuccess).toHaveBeenCalledWith('webhook-1', mockLogger)
    expect(mockUpdateWebhookProviderConfig).toHaveBeenCalledExactlyOnceWith(
      'webhook-1',
      expect.objectContaining({ lastProcessedUidByMailbox: { INBOX: 41 }, lastCheckedTimestamp }),
      expect.anything()
    )
  })

  it('keeps a later mailbox where it was when the refusal lands on its first email', async () => {
    mailboxesWith({ INBOX: [41, 42], Archive: [7, 8] })
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce(usageLimitRefusal)

    const result = await poll({
      mailbox: ['INBOX', 'Archive'],
      lastProcessedUidByMailbox: { INBOX: 40, Archive: 6 },
      lastCheckedTimestamp: '2026-12-01T00:00:00.000Z',
    })

    expect(result).toBe('skipped')
    expect(mockUpdateWebhookProviderConfig).toHaveBeenCalledExactlyOnceWith(
      'webhook-1',
      expect.objectContaining({ lastProcessedUidByMailbox: { INBOX: 42, Archive: 6 } }),
      expect.anything()
    )
  })

  it('saves the exact first-poll search window while a refusal holds its mail', async () => {
    mailboxWith([41, 42])
    mockProcessEvent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce(usageLimitRefusal)

    await poll({})

    const client = await mockCreateSecureImapClient.mock.results[0].value
    const [criteria] = client.search.mock.calls[0] as [{ since: Date }]
    const [, saved] = mockUpdateWebhookProviderConfig.mock.calls[0]
    const savedMs = Date.parse(
      String((saved as { lastCheckedTimestamp?: string }).lastCheckedTimestamp)
    )
    expect(savedMs - 60_000).toBe(criteria.since.getTime())
  })
})
