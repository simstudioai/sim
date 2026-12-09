import { createLogger } from '@sim/logger'
import { jsonResponse } from '@sim/testing/helpers/http'
import { idempotencyServiceMock } from '@sim/testing/mocks/idempotency-service.mock'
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
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/idempotency/service', () => idempotencyServiceMock)
vi.mock('@/lib/knowledge/documents/secure-fetch.server', () => knowledgeSecureFetchMock)
vi.mock('@/lib/webhooks/processor', () => webhooksProcessorMock)
vi.mock('@/lib/webhooks/polling/utils', () => webhooksPollingUtilsMock)

import { outlookPollingHandler } from '@/lib/webhooks/polling/outlook'
import type { PollWebhookContext } from '@/lib/webhooks/polling/types'

const {
  mockUpdateWebhookProviderConfig: mockUpdateConfig,
  mockResolveOAuthCredential,
  mockMarkWebhookFailed,
} = webhooksPollingUtilsMockFns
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
