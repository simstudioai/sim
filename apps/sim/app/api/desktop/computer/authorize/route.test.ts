/** @vitest-environment node */
import { authMockFns } from '@sim/testing'
import { rateLimiterMock, rateLimiterMockFns } from '@sim/testing/mocks/rate-limiter.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('@/lib/computer-use/application/authorize', () => ({
  authorizeComputerUse: {
    operation: {
      id: 'desktop.computer.execute',
      capability: 'copilot.use',
      principalKinds: ['session'],
    },
    execute: mocks.execute,
  },
}))

import { POST } from '@/app/api/desktop/computer/authorize/route'

const request = (body: unknown) =>
  new NextRequest('http://localhost/api/desktop/computer/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
describe('computer authorization route', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'session-1' },
    })
    rateLimiterMockFns.mockEnforceUserRateLimit.mockResolvedValue(null)
    mocks.execute.mockResolvedValue({
      toolName: 'computer',
      chatId: 'chat-1',
      args: { action: 'list_apps' },
    })
  })
  it('authenticates before parsing malformed requests', async () => {
    authMockFns.mockGetSession.mockResolvedValueOnce(null)
    expect((await POST(request({ args: 'forged' }))).status).toBe(401)
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('accepts only a tool ID, never renderer-provided target or chat authority', async () => {
    expect(
      (await POST(request({ toolCallId: 'call-1', args: { action: 'click' }, chatId: 'chat-2' })))
        .status
    ).toBe(400)
    expect(mocks.execute).not.toHaveBeenCalled()
  })
})

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
