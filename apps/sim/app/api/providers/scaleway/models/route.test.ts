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

import { GET } from '@/app/api/providers/scaleway/models/route'

const { mockGetBYOKKey } = apiKeyByokMockFns

const PROJECT_ID = '78e655b5-feb0-417c-bb3f-8c448bd0e8da'

const mockGetSession = authMockFns.mockGetSession
const { mockFilterBlacklistedModels } = providersUtilsMockFns
const { mockResolveEffectiveWorkspacePermission } = workspaceAuthzMockFns

const requestWithWorkspace = (workspaceId?: string) => {
  const url = new URL('http://localhost:3000/api/providers/scaleway/models')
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

describe('GET /api/providers/scaleway/models', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch)

    mockFilterBlacklistedModels.mockImplementation((models: string[]) => models)
    mockGetBYOKKey.mockResolvedValue(null)
    mockGetSession.mockResolvedValue(null)
    mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
  })

  it('drops the embedding and speech-to-text models Scaleway lists without a type', async () => {
    grantWorkspaceAccess()
    mockGetBYOKKey.mockResolvedValue({ apiKey: 'byok-scaleway-key' })
    mockFetch.mockResolvedValue(
      jsonResponse({
        object: 'list',
        data: [
          { id: 'whisper-large-v3', object: 'model' },
          { id: 'qwen3-embedding-8b', object: 'model' },
          { id: 'bge-multilingual-gemma2', object: 'model' },
          { id: 'qwen3.8-27b', object: 'model' },
          { id: 'voxtral-small-24b-2507', object: 'model' },
        ],
      })
    )

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      models: ['scaleway/qwen3.8-27b', 'scaleway/voxtral-small-24b-2507'],
    })
    expect(fetchAuthHeader()).toBe('Bearer byok-scaleway-key')
  })

  it("lists the models of the key's Project, not the default Project", async () => {
    grantWorkspaceAccess()
    const baseUrl = `https://api.scaleway.ai/${PROJECT_ID}/v1`
    mockGetBYOKKey.mockResolvedValue({ apiKey: 'byok-scaleway-key', baseUrl })
    mockFetch.mockResolvedValue(jsonResponse({ object: 'list', data: [{ id: 'qwen3.8-27b' }] }))

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(await res.json()).toEqual({ models: ['scaleway/qwen3.8-27b'] })
    expect(mockFetch.mock.calls[0]?.[0]).toBe(`${baseUrl}/models`)
  })

  it.each([
    'https://evil.example/v1',
    `https://api.scaleway.ai.evil.example/${PROJECT_ID}/v1`,
    `https://api.scaleway.ai@evil.example/${PROJECT_ID}/v1`,
  ])('never sends the key to a stored URL on another host: %s', async (baseUrl) => {
    grantWorkspaceAccess()
    mockGetBYOKKey.mockResolvedValue({ apiKey: 'byok-scaleway-key', baseUrl })

    const res = await GET(requestWithWorkspace('ws-1'), { params: Promise.resolve({}) })

    expect(await res.json()).toEqual({ models: [] })
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
