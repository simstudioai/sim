import { mothershipAsyncRunsMock } from '@sim/testing/mocks/mothership-async-runs.mock'
import { mothershipChatStatusMock } from '@sim/testing/mocks/mothership-chat-status.mock'
import {
  mothershipClientToolWaiterMock,
  mothershipClientToolWaiterMockFns,
} from '@sim/testing/mocks/mothership-client-tool-waiter.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)
vi.mock('@/lib/mothership/request/tools/client', () => mothershipClientToolWaiterMock)
vi.mock('@/lib/mothership/request/tools/client-settlement.server', () => ({
  settleClientToolCall: vi.fn(),
}))
vi.mock('@/lib/mothership/request/tools/client-completion-seal.server', () => ({
  sealClientToolSettlement: vi.fn(),
}))
vi.mock('@/lib/mothership/chat-status', () => mothershipChatStatusMock)

import { MAX_CHAT_MESSAGE_LENGTH } from '@/lib/mothership/chat/context-limits'
import { waitForUserAnswer } from '@/lib/mothership/request/tools/wait-for-user'

describe('waitForUserAnswer', () => {
  it('hands the agent an answer no longer than a chat message may be', async () => {
    mothershipClientToolWaiterMockFns.mockWaitForClientToolCompletion.mockResolvedValueOnce({
      status: 'success',
      data: { answer: 'message', message: 'x'.repeat(MAX_CHAT_MESSAGE_LENGTH + 10) },
    })

    const result = await waitForUserAnswer({
      toolCallId: 'wait-call',
      runId: 'run-1',
      userId: 'user-1',
      timeoutMs: 60_000,
    })

    expect(result?.data).toEqual({
      outcome: 'message',
      userMessage: 'x'.repeat(MAX_CHAT_MESSAGE_LENGTH),
    })
  })
})
