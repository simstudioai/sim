import { authMockFns, createMockRequest, resetEnvMock, setEnv } from '@sim/testing'
import { jsonResponse } from '@sim/testing/helpers/http'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { workspaceContextMock } from '@sim/testing/mocks/workspace-context.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
}))

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

import { GET } from '@/app/api/providers/together/models/route'
import { getStaticProviderModels } from '@/providers/models'

const STATIC_MODELS = getStaticProviderModels('together').map((model) => model.id)

const mockGetSession = authMockFns.mockGetSession
const mockGetBYOKKey = apiKeyByokMockFns.mockGetBYOKKey
const { mockFilterBlacklistedModels, mockIsProviderBlacklisted } = providersUtilsMockFns
const { mockResolveEffectiveWorkspacePermission } = workspaceAuthzMockFns

/**
 * Builds a request whose query string carries the given workspaceId. Passing
 * `undefined` omits the param entirely; passing `''` produces `?workspaceId=`.
 */
const requestWithWorkspace = (workspaceId?: string) => {
  const url = new URL('http://localhost:3000/api/providers/together/models')
  if (workspaceId !== undefined) {
    url.searchParams.set('workspaceId', workspaceId)
  }
  return createMockRequest('GET', undefined, {}, url.toString())
}

const fetchAuthHeader = () => {
  const init = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined
  const headers = init?.headers as Record<string, string> | undefined
  return headers?.Authorization
}

describe('GET /api/providers/together/models', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)

    setEnv({ TOGETHER_API_KEY: undefined })
    mockIsProviderBlacklisted.mockReturnValue(false)
    mockFilterBlacklistedModels.mockImplementation((models: string[]) => models)
    mockGetBYOKKey.mockResolvedValue(null)
    mockGetSession.mockResolvedValue(null)
    mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
    setEnvFlags({ isHosted: false })
  })

  afterAll(() => {
    resetEnvMock()
    resetEnvFlagsMock()
  })

  it('uses the BYOK key when a workspace, session, and permission are present', async () => {
    setEnv({ TOGETHER_API_KEY: 'env-together-key' })
    mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
    mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
    mockGetBYOKKey.mockResolvedValue({ apiKey: 'byok-together-key' })
    mockFetch.mockResolvedValue(jsonResponse([{ id: 'moonshotai/Kimi-K2-Instruct' }]))

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      models: [...STATIC_MODELS, 'together/moonshotai/Kimi-K2-Instruct'],
    })

    expect(mockGetBYOKKey).toHaveBeenCalledWith('ws-1', 'together')
    expect(fetchAuthHeader()).toBe('Bearer byok-together-key')
  })

  it('falls back to the env key when the session user lacks workspace permission', async () => {
    setEnv({ TOGETHER_API_KEY: 'env-together-key' })
    mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
    mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
    mockFetch.mockResolvedValue(jsonResponse([{ id: 'moonshotai/Kimi-K2-Instruct' }]))

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      models: [...STATIC_MODELS, 'together/moonshotai/Kimi-K2-Instruct'],
    })
    expect(mockGetBYOKKey).not.toHaveBeenCalled()
    expect(fetchAuthHeader()).toBe('Bearer env-together-key')
  })

  it("never lists the catalog with Sim's env key on hosted", async () => {
    setEnvFlags({ isHosted: true })
    setEnv({ TOGETHER_API_KEY: 'env-together-key' })
    mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
    mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
    mockFetch.mockResolvedValue(jsonResponse([{ id: 'moonshotai/Kimi-K2-Instruct' }]))

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ models: STATIC_MODELS })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('lists a discovered model the static catalog covers once, under its catalog id', async () => {
    setEnv({ TOGETHER_API_KEY: 'env-together-key' })
    mockFetch.mockResolvedValue(jsonResponse([{ id: 'zai-org/glm-5.3' }]))

    const res = await GET(requestWithWorkspace(), { params: Promise.resolve({}) })

    expect(await res.json()).toEqual({ models: STATIC_MODELS })
  })
})
