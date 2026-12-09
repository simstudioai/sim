import { authMockFns, createMockRequest } from '@sim/testing'
import { jsonResponse } from '@sim/testing/helpers/http'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { workspaceContextMock } from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
}))

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

import { GET } from '@/app/api/providers/vercel-ai-gateway/models/route'

const { mockGetBYOKKey } = apiKeyByokMockFns

const mockGetSession = authMockFns.mockGetSession
const { mockFilterBlacklistedModels, mockIsProviderBlacklisted } = providersUtilsMockFns
const { mockResolveEffectiveWorkspacePermission } = workspaceAuthzMockFns

const requestWithWorkspace = (workspaceId?: string) => {
  const url = new URL('http://localhost:3000/api/providers/vercel-ai-gateway/models')
  if (workspaceId !== undefined) {
    url.searchParams.set('workspaceId', workspaceId)
  }
  return createMockRequest('GET', undefined, {}, url.toString())
}

const grantWorkspaceAccess = () => {
  mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
  mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
}

const fetchAuthHeader = () => {
  const init = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined
  const headers = init?.headers as Record<string, string> | undefined
  return headers?.Authorization
}

describe('GET /api/providers/vercel-ai-gateway/models', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)

    mockIsProviderBlacklisted.mockReturnValue(false)
    mockFilterBlacklistedModels.mockImplementation((models: string[]) => models)
    mockGetBYOKKey.mockResolvedValue(null)
    mockGetSession.mockResolvedValue(null)
    mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
  })

  it('returns empty models when the workspace has no stored BYOK key (never falls back to a hosted key)', async () => {
    grantWorkspaceAccess()

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ models: [] })
    expect(mockGetBYOKKey).toHaveBeenCalledWith('ws-1', 'vercel-ai-gateway')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('does not call getBYOKKey when the session user lacks workspace permission', async () => {
    mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ models: [] })
    expect(mockGetBYOKKey).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('lists only chat models from the gateway catalog with the workspace BYOK key', async () => {
    grantWorkspaceAccess()
    mockGetBYOKKey.mockResolvedValue({ apiKey: 'byok-gateway-key' })
    mockFetch.mockResolvedValue(
      jsonResponse({
        object: 'list',
        data: [
          { id: 'anthropic/claude-haiku-4.5', type: 'language' },
          { id: 'anthropic/claude-haiku-4.5-batch', type: 'language' },
          { id: 'openai/text-embedding-3-small', type: 'embedding' },
          { id: 'google/imagen-4.0-generate', type: 'image' },
          { id: 'openai/gpt-5-mini', type: 'language' },
        ],
      })
    )

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      models: [
        'vercel-ai-gateway/anthropic/claude-haiku-4.5',
        'vercel-ai-gateway/openai/gpt-5-mini',
      ],
    })
    expect(fetchAuthHeader()).toBe('Bearer byok-gateway-key')
  })
})
