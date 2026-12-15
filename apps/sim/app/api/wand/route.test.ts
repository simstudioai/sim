/**
 * @vitest-environment node
 */
import { createMockRequest, createRouteContext } from '@sim/testing'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockGenerateInWorkspace } = vi.hoisted(() => ({ mockGenerateInWorkspace: vi.fn() }))

vi.mock('@/lib/wand/application/generate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wand/application/generate')>()),
  generateWandInWorkspace: { execute: mockGenerateInWorkspace },
}))

import { OutboundRoutingError } from '@/lib/core/network/routing'
import { WandStreamStartError, WandUpstreamError } from '@/lib/wand/application/generate'
import { POST } from '@/app/api/wand/route'

const EGRESS_UNAVAILABLE = "The organization's egress route is unavailable"

function wandRequest(stream: boolean) {
  return createMockRequest('POST', { prompt: 'Write a cron', workspaceId: 'ws-1', stream })
}

describe('wand route egress failures', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
  })

  it('answers 503 when the gateway fails a non-streaming generation', async () => {
    mockGenerateInWorkspace.mockRejectedValueOnce(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))
    const response = await POST(wandRequest(false), createRouteContext({}))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ success: false, error: EGRESS_UNAVAILABLE })
  })

  it('answers 503 when the gateway fails to open a stream', async () => {
    mockGenerateInWorkspace.mockRejectedValueOnce(
      new WandStreamStartError(new OutboundRoutingError('GATEWAY_UNAVAILABLE'), 'openai', 'gpt-4o')
    )
    const response = await POST(wandRequest(true), createRouteContext({}))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ success: false, error: EGRESS_UNAVAILABLE })
  })
})

describe('wand route provider failures', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
  })

  it.each([
    ['openai', 401, 'Authentication failed. Please check your API key configuration.'],
    ['openai', 429, 'Rate limit exceeded. Please try again later.'],
    [
      'openai',
      502,
      'The wand generation service is currently unavailable. Please try again later.',
    ],
    [
      'azure-openai',
      404,
      'Azure OpenAI deployment not found. Please check your model deployment configuration.',
    ],
  ])('answers a %s %i with its client message', async (providerId, status, error) => {
    mockGenerateInWorkspace.mockRejectedValueOnce(
      new WandUpstreamError(
        status,
        `API error (${status}): The API deployment for this resource does not exist.`,
        providerId,
        'gpt-4o'
      )
    )
    const response = await POST(wandRequest(false), createRouteContext({}))
    expect(response.status).toBe(status)
    await expect(response.json()).resolves.toEqual({ success: false, error })
  })
})
