import { authMockFns, createMockRequest, resetEnvMock, setEnv } from '@sim/testing'
import { jsonResponse } from '@sim/testing/helpers/http'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { workspaceContextMock } from '@sim/testing/mocks/workspace-context.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch, mockPinnedFetch } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockPinnedFetch: vi.fn(),
}))

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

import { GET } from '@/app/api/providers/litellm/models/route'

const mockGetSession = authMockFns.mockGetSession
const mockGetBYOKKey = apiKeyByokMockFns.mockGetBYOKKey
const { mockFilterBlacklistedModels, mockIsProviderBlacklisted } = providersUtilsMockFns
const { mockResolveEffectiveWorkspacePermission } = workspaceAuthzMockFns
const { mockValidateUrlWithDNS, mockCreatePinnedFetchWithDispatcher } = inputValidationMockFns

const STORED_ENDPOINT = 'https://litellm.example.com'

const requestWithWorkspace = (workspaceId?: string) => {
  const url = new URL('http://localhost:3000/api/providers/litellm/models')
  if (workspaceId !== undefined) url.searchParams.set('workspaceId', workspaceId)
  return createMockRequest('GET', undefined, {}, url.toString())
}

const signInAs = (permission: 'admin' | 'read' | null) => {
  mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1' } })
  mockResolveEffectiveWorkspacePermission.mockResolvedValue(permission)
}

describe('GET /api/providers/litellm/models', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)
    mockFetch.mockReset()
    mockPinnedFetch.mockReset()
    setEnv({ LITELLM_BASE_URL: undefined, LITELLM_API_KEY: undefined })
    mockIsProviderBlacklisted.mockReturnValue(false)
    mockFilterBlacklistedModels.mockImplementation((models: string[]) => models)
    mockGetBYOKKey.mockReset()
    mockGetBYOKKey.mockResolvedValue({
      apiKey: 'workspace-proxy-key',
      isBYOK: true,
      scope: 'workspace',
      baseUrl: STORED_ENDPOINT,
    })
    mockGetSession.mockResolvedValue(null)
    mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
    mockValidateUrlWithDNS.mockReset()
    mockCreatePinnedFetchWithDispatcher.mockReset()
    mockCreatePinnedFetchWithDispatcher.mockReturnValue({
      fetch: mockPinnedFetch,
      dispatcher: { close: async () => {}, destroy: async () => {} },
    })
  })

  afterAll(() => {
    resetEnvMock()
    vi.unstubAllGlobals()
  })

  it("lists nothing for a non-member and never reads the workspace's key", async () => {
    signInAs(null)

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(await res.json()).toEqual({ models: [] })
    expect(mockGetBYOKKey).not.toHaveBeenCalled()
    expect(mockPinnedFetch).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("lists a member's stored endpoint through a fetch pinned to the validated address", async () => {
    signInAs('read')
    mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '203.0.113.10',
      originalHostname: 'litellm.example.com',
    })
    mockPinnedFetch.mockResolvedValue(jsonResponse({ data: [{ id: 'llama-3' }] }))

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(await res.json()).toEqual({ models: ['litellm/llama-3'] })
    expect(mockCreatePinnedFetchWithDispatcher).toHaveBeenCalledWith(
      '203.0.113.10',
      expect.objectContaining({ profile: 'selfHostedService' })
    )
    expect(mockPinnedFetch).toHaveBeenCalledWith(
      'https://litellm.example.com/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer workspace-proxy-key' }),
      })
    )
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('lists nothing, and connects nowhere, when the stored endpoint now resolves to a blocked address', async () => {
    signInAs('read')
    mockValidateUrlWithDNS.mockResolvedValue({
      isValid: false,
      error: 'LiteLLM endpoint resolves to a blocked IP address',
    })
    setEnv({ LITELLM_BASE_URL: 'http://litellm.internal' })

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(await res.json()).toEqual({ models: [] })
    expect(mockCreatePinnedFetchWithDispatcher).not.toHaveBeenCalled()
    expect(mockPinnedFetch).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('lists nothing once its deadline passes when the stored endpoint stalls', async () => {
    signInAs('read')
    mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '203.0.113.10',
      originalHostname: 'litellm.example.com',
    })
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    mockPinnedFetch.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        })
    )

    const listing = GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })
    await vi.waitFor(() => expect(mockPinnedFetch).toHaveBeenCalled())
    deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'))

    expect(await (await listing).json()).toEqual({ models: [] })
    timeout.mockRestore()
  })
})
