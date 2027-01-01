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
  mothershipChatMessagesMock,
  mothershipChatMessagesMockFns,
} from '@sim/testing/mocks/mothership-chat-messages.mock'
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
vi.mock('@/lib/mothership/chat/messages-store', () => mothershipChatMessagesMock)

const { mockChatContext, mockStashSteer } = vi.hoisted(() => ({
  mockChatContext: vi.fn(),
  mockStashSteer: vi.fn(),
}))
vi.mock('@/lib/mothership/chat/steered-messages', () => ({ stashSteer: mockStashSteer }))
vi.mock('@/lib/mothership/chat/application/context', () => ({
  resolveOwnedChatContext: mockChatContext,
}))
vi.mock('@/lib/core/application/workspace-authorization', () => workspaceAuthorizationMock)

import { POST } from '@/app/api/copilot/chat/steer/route'

const { mockAuthorizeWorkspaceOperation: mockAuthorize } = workspaceAuthorizationMockFns
const { mockFetchWorker } = mothershipWorkerFetchMockFns
const mockAuthenticate = authMockFns.mockGetSession
const mockGetLatestRunForStream = mothershipAsyncRunsMockFns.mockGetLatestRunForStream
const mockAppend = mothershipChatMessagesMockFns.mockAppendCopilotChatMessages

const STREAM_ID = '0b9e3d6c-4a47-4c8e-9a51-1f2e3d4c5b6a'
const STEERING_ID = '7f1c2b3a-9d8e-4f6a-8b7c-6d5e4f3a2b1c'

function steerRequest(overrides: Record<string, unknown> = {}) {
  return createMockRequest('POST', {
    streamId: STREAM_ID,
    chatId: 'chat-1',
    steeringId: STEERING_ID,
    content: 'focus on the tests',
    ...overrides,
  })
}

function workerAnswers(status: number, body: unknown) {
  mockFetchWorker.mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  )
}

describe('POST /api/copilot/chat/steer', () => {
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
    workerAnswers(200, { steeringId: STEERING_ID, status: 'queued' })
    mockAppend.mockResolvedValue(undefined)
    mockStashSteer.mockResolvedValue(undefined)
  })

  it('steers through the v2 endpoint, whose answer is a disposition rather than v1’s acceptance', async () => {
    await POST(steerRequest())

    const [url, init] = mockFetchWorker.mock.calls[0]
    expect(url).toBe('http://mothership.test/api/streams/steer/v2')
    expect(JSON.parse(init.body)).toEqual({
      messageId: STREAM_ID,
      steeringId: STEERING_ID,
      content: 'focus on the tests',
    })
  })

  it('stashes the text for the run to store when it applies it, writing no transcript row now', async () => {
    const response = await POST(steerRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ steeringId: STEERING_ID, status: 'queued' })
    expect(mockStashSteer).toHaveBeenCalledWith({
      chatId: 'chat-1',
      streamId: STREAM_ID,
      steeringId: STEERING_ID,
      content: 'focus on the tests',
    })
    expect(mockStashSteer.mock.invocationCallOrder[0]).toBeLessThan(
      mockFetchWorker.mock.invocationCallOrder[0]
    )
    expect(mockAppend).not.toHaveBeenCalled()
  })

  it('answers an applied input with where it landed, leaving its row to the run’s stream', async () => {
    workerAnswers(200, { steeringId: STEERING_ID, status: 'applied', eventSeq: 12, textOffset: 40 })

    const response = await POST(steerRequest())

    expect(await response.json()).toEqual({
      steeringId: STEERING_ID,
      status: 'applied',
      eventSeq: 12,
      textOffset: 40,
    })
    expect(mockAppend).not.toHaveBeenCalled()
  })

  it('answers 503 steering_not_sent, never asking the worker, when the text cannot be stashed', async () => {
    mockStashSteer.mockRejectedValue(new Error('redis down'))

    const response = await POST(steerRequest())

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'steering_not_sent' })
    expect(mockFetchWorker).not.toHaveBeenCalled()
  })

  it('answers an input the run ended without and leaves it out of the run’s turn', async () => {
    workerAnswers(200, { steeringId: STEERING_ID, status: 'not_applied' })

    const response = await POST(steerRequest())

    expect(await response.json()).toEqual({ steeringId: STEERING_ID, status: 'not_applied' })
    expect(mockAppend).not.toHaveBeenCalled()
  })

  it.each([
    [429, 'steering_capacity'],
    [422, 'steering_image_limit'],
    [409, 'steering_conflict'],
    [404, 'steering_target_missing'],
  ])('forwards the worker’s %i %s refusal with its code', async (status, code) => {
    workerAnswers(status, { error: 'refused', code })

    const response = await POST(steerRequest())

    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ code })
    expect(mockAppend).not.toHaveBeenCalled()
  })

  it('answers 502 when the worker fails or cannot be reached', async () => {
    workerAnswers(500, { error: 'boom' })
    const failed = await POST(steerRequest())
    expect(failed.status).toBe(502)
    expect(await failed.json()).toMatchObject({ code: 'steering_unavailable' })

    mockFetchWorker.mockRejectedValue(new Error('ECONNRESET'))
    expect((await POST(steerRequest())).status).toBe(502)
  })

  it('answers 502 for a success body that is not a disposition', async () => {
    workerAnswers(200, { queued: true })

    expect((await POST(steerRequest())).status).toBe(502)
    expect(mockAppend).not.toHaveBeenCalled()
  })

  it('rejects a chat that does not own the stream', async () => {
    mockGetLatestRunForStream.mockResolvedValue({ chatId: 'other-chat' })

    const response = await POST(steerRequest())

    expect(response.status).toBe(403)
    expect(mockFetchWorker).not.toHaveBeenCalled()
  })

  it('refuses a stream with no owned run', async () => {
    mockGetLatestRunForStream.mockResolvedValue(null)
    expect((await POST(steerRequest())).status).toBe(404)
    expect(mockFetchWorker).not.toHaveBeenCalled()
  })

  it('rechecks current workspace permission before controlling the run', async () => {
    mockAuthorize.mockRejectedValue(new Error('access revoked'))
    expect((await POST(steerRequest())).status).toBe(500)
    expect(mockFetchWorker).not.toHaveBeenCalled()
  })
})
