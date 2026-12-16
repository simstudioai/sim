import {
  invitationsSendMock,
  invitationsSendMockFns,
} from '@sim/testing/mocks/invitations-send.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/invitations/send', () => invitationsSendMock)

import { directGrantOutboxHandlers } from '@/lib/invitations/direct-grant'
import { DIRECT_GRANT_EMAIL_EVENT_TYPE } from '@/lib/invitations/direct-grant-event'

const mockSendWorkspaceAddedEmail = invitationsSendMockFns.mockSendWorkspaceAddedEmail

describe('direct-grant notification delivery', () => {
  it('retries provider-declined notification delivery instead of dropping it', async () => {
    mockSendWorkspaceAddedEmail.mockResolvedValueOnce({
      success: false,
      error: 'Provider unavailable',
    })

    await expect(
      directGrantOutboxHandlers[DIRECT_GRANT_EMAIL_EVENT_TYPE](
        {
          email: 'member@example.com',
          inviterName: 'Owner',
          workspaceId: 'ws-1',
          workspaceName: 'Workspace 1',
        },
        {
          eventId: 'email-1',
          eventType: DIRECT_GRANT_EMAIL_EVENT_TYPE,
          attempts: 0,
          maxAttempts: 10,
          signal: new AbortController().signal,
          checkpointPayload: vi.fn(),
        }
      )
    ).rejects.toThrow('Provider unavailable')
  })
})
