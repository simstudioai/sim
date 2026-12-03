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
  const { mockUpdateWebhookProviderConfig } = webhooksPollingUtilsMockFns
  const mockProcessEvent = webhooksProcessorMockFns.mockProcessPolledWebhookEvent

  /** A mailbox holding two new messages, fetched through the client `createSecureImapClient` returns. */
  function mailboxWithTwoMessages() {
    mockHasImapEnvironmentReferences.mockReturnValue(false)
    mockCreateSecureImapClient.mockResolvedValue({
      connect: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
      mailboxOpen: vi.fn(async () => ({ uidValidity: 7 })),
      search: vi.fn(async () => [41, 42]),
      fetch: async function* () {
        for (const uid of [41, 42]) {
          yield { uid, envelope: { subject: `message ${uid}` }, bodyStructure: {} }
        }
      },
    })
  }

  it('keeps the UIDs when admission capacity refuses mail after earlier mail in the batch succeeded', async () => {
    mailboxWithTwoMessages()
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
})
