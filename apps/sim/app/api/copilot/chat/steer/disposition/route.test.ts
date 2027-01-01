import { authMockFns } from '@sim/testing/mocks/auth.mock'
import {
  mothershipAgentUrlMock,
  mothershipAgentUrlMockFns,
} from '@sim/testing/mocks/mothership-agent-url.mock'
import {
  mothershipAsyncRunsMock,
  mothershipAsyncRunsMockFns,
} from '@sim/testing/mocks/mothership-async-runs.mock'
import {
  mothershipWorkerFetchMock,
  mothershipWorkerFetchMockFns,
} from '@sim/testing/mocks/mothership-worker-fetch.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import {
  workspaceAuthorizationMock,
  workspaceAuthorizationMockFns,
} from '@sim/testing/mocks/workspace-authorization.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)
vi.mock('@/lib/mothership/request/worker/fetch', () => mothershipWorkerFetchMock)
vi.mock('@/lib/mothership/server/agent-url', () => mothershipAgentUrlMock)

const { mockChatContext } = vi.hoisted(() => ({
  mockChatContext: vi.fn(),
}))
vi.mock('@/lib/mothership/chat/application/context', () => ({
  resolveOwnedChatContext: mockChatContext,
}))
vi.mock('@/lib/core/application/workspace-authorization', () => workspaceAuthorizationMock)

import { POST } from '@/app/api/copilot/chat/steer/disposition/route'

const { mockAuthorizeWorkspaceOperation: mockAuthorize } = workspaceAuthorizationMockFns
const { mockFetchWorker } = mothershipWorkerFetchMockFns
const mockAuthenticate = authMockFns.mockGetSession
const mockGetLatestRunForStream = mothershipAsyncRunsMockFns.mockGetLatestRunForStream

const STREAM_ID = '0b9e3d6c-4a47-4c8e-9a51-1f2e3d4c5b6a'
const STEERING_ID = '7f1c2b3a-9d8e-4f6a-8b7c-6d5e4f3a2b1c'

function dispositionRequest(overrides: Record<string, unknown> = {}) {
  return createMockRequest('POST', {
    streamId: STREAM_ID,
    chatId: 'chat-1',
    steeringId: STEERING_ID,
    ...overrides,
  })
}

function workerAnswers(status: number, body: unknown) {
  mockFetchWorker.mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  )
}

describe('POST /api/copilot/chat/steer/disposition', () => {
  beforeEach(() => {
    mothershipAgentUrlMockFns.mockGetMothershipBaseURL.mockResolvedValue('http://mothership.test')
    mockChatContext.mockResolvedValue({
      chatId: 'chat-1',
      userId: 'user-1',
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: false,
    })
    mockAuthorize.mockResolvedValue(undefined)
    mockAuthenticate.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
    mockGetLatestRunForStream.mockResolvedValue({ chatId: 'chat-1', workspaceId: 'workspace-1' })
    workerAnswers(200, { steeringId: STEERING_ID, status: 'unknown' })
  })

  it('reads the disposition from the worker without sending the input, so it cannot queue it', async () => {
    const response = await POST(dispositionRequest())

    expect(await response.json()).toEqual({ steeringId: STEERING_ID, status: 'unknown' })
    const [url, init] = mockFetchWorker.mock.calls[0]
    expect(url).toBe('http://mothership.test/api/streams/steer/v2/disposition')
    expect(JSON.parse(init.body)).toEqual({ messageId: STREAM_ID, steeringId: STEERING_ID })
  })

  it('forwards a missing run as 404 and an unreachable worker as 502', async () => {
    workerAnswers(404, { code: 'steering_target_missing' })
    expect((await POST(dispositionRequest())).status).toBe(404)

    mockFetchWorker.mockRejectedValue(new Error('ECONNRESET'))
    expect((await POST(dispositionRequest())).status).toBe(502)
  })

  it('refuses a chat that does not own the stream, as the steer route does', async () => {
    mockGetLatestRunForStream.mockResolvedValue({ chatId: 'other-chat' })

    expect((await POST(dispositionRequest())).status).toBe(403)
    expect(mockFetchWorker).not.toHaveBeenCalled()
  })
})
