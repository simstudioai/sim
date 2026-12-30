import {
  auditMock,
  authMockFns,
  createMockRequest,
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  createMockWorkspaceApplicationContext,
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/posthog/server', () => posthogServerMock)

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

import { GET, POST } from '@/app/api/workspaces/[id]/byok-keys/route'

const mockGetSession = authMockFns.mockGetSession
const { mockGetUserEntityPermissions } = permissionsMockFns
const { mockEncryptSecret, mockDecryptSecret } = encryptionMockFns
workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockImplementation(
  (...args: unknown[]) => mockGetUserEntityPermissions(...args)
)
workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext.mockImplementation(
  async (workspaceId: string) =>
    createMockWorkspaceApplicationContext({ workspaceId, billedAccountUserId: 'billing' })
)

const WORKSPACE_ID = 'workspace-1'
const routeContext = createRouteContext({ id: WORKSPACE_ID })

const storedKeyRow = (id: string, name: string | null = null) => ({
  id,
  providerId: 'openai',
  encryptedApiKey: `encrypted-${id}`,
  baseUrl: null,
  name,
  createdBy: 'user-1',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
})

describe('workspace BYOK keys route', () => {
  beforeEach(() => {
    resetDbChainMock()

    mockGetSession.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session' } })
    mockGetUserEntityPermissions.mockResolvedValue('admin')
    mockEncryptSecret.mockResolvedValue({ encrypted: 'encrypted-value', iv: 'iv' })
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'sk-decrypted-value-'),
    }))
  })

  afterEach(() => {
    resetEnvFlagsMock()
  })

  afterAll(() => {
    resetDbChainMock()
  })

  describe('GET', () => {
    it('lists every stored key with name and masked value', async () => {
      queueTableRows(schemaMock.workspaceBYOKKeys, [
        storedKeyRow('key-1', 'Production'),
        storedKeyRow('key-2'),
      ])

      const res = await GET(createMockRequest('GET'), routeContext)

      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.keys).toHaveLength(2)
      expect(body.keys[0]).toMatchObject({ id: 'key-1', name: 'Production', providerId: 'openai' })
      expect(body.keys[0].maskedKey).toBe('sk-dec...ey-1')
      expect(body.keys[1]).toMatchObject({ id: 'key-2', name: null })
    })
  })

  describe('POST', () => {
    it('returns 403 when the user is not a workspace admin', async () => {
      mockGetUserEntityPermissions.mockResolvedValue('write')

      const res = await POST(
        createMockRequest('POST', { providerId: 'openai', apiKey: 'sk-new' }),
        routeContext
      )

      expect(res.status).toBe(403)
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
    })

    it('rejects adding a key beyond the per-provider cap', async () => {
      queueTableRows(schemaMock.workspaceBYOKKeys, [{ keyCount: 10 }])

      const res = await POST(
        createMockRequest('POST', { providerId: 'openai', apiKey: 'sk-new-key' }),
        routeContext
      )

      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.error).toContain('at most 10 keys')
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
      expect(mockEncryptSecret).not.toHaveBeenCalled()
    })

    it('returns 404 when the keyId does not exist in the workspace', async () => {
      queueTableRows(schemaMock.workspaceBYOKKeys, [])

      const res = await POST(
        createMockRequest('POST', { providerId: 'openai', apiKey: 'sk-rotated', keyId: 'missing' }),
        routeContext
      )

      expect(res.status).toBe(404)
      expect(dbChainMockFns.set).not.toHaveBeenCalled()
      expect(mockEncryptSecret).not.toHaveBeenCalled()
    })

    it.each([
      ['cloud metadata', 'http://169.254.169.254/latest'],
      ['loopback', 'http://127.0.0.1:4000'],
      ['private network', 'http://10.0.0.5:4000'],
    ])('refuses a LiteLLM endpoint on a %s address without storing it', async (_label, baseUrl) => {
      setEnvFlags({ isHosted: true })
      const res = await POST(
        createMockRequest('POST', { providerId: 'litellm', baseUrl, apiKey: 'sk-proxy' }),
        routeContext
      )

      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain('LiteLLM endpoint')
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
      expect(mockEncryptSecret).not.toHaveBeenCalled()
    })

    /** The secret each URL form carries, built at run time so no credential sits in source. */
    const SECRET = `probe-${Date.now()}`
    const withCredentials = new URL('https://93.184.216.34')
    withCredentials.username = 'admin'
    withCredentials.password = SECRET

    it.each([
      ['credentials', withCredentials.toString()],
      ['a query token', `https://93.184.216.34/v1?token=${SECRET}`],
      ['a fragment', `https://93.184.216.34/#${SECRET}`],
    ])(
      'refuses a LiteLLM endpoint whose URL holds %s, which would be listed to every member',
      async (_label, baseUrl) => {
        const res = await POST(
          createMockRequest('POST', { providerId: 'litellm', baseUrl, apiKey: 'sk-proxy' }),
          routeContext
        )

        expect(res.status).toBe(400)
        expect(JSON.stringify(await res.json())).not.toContain(SECRET)
        expect(dbChainMockFns.values).not.toHaveBeenCalled()
        expect(mockEncryptSecret).not.toHaveBeenCalled()
      }
    )

    it.each([
      [
        'a non-endpoint provider given a base URL',
        { providerId: 'openai', apiKey: 'sk-new', baseUrl: 'https://93.184.216.34' },
      ],
    ])('refuses %s', async (_label, body) => {
      const res = await POST(createMockRequest('POST', body), routeContext)

      expect(res.status).toBe(400)
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
      expect(mockEncryptSecret).not.toHaveBeenCalled()
    })

    it('stores the Project URL of a Scaleway key, on the Scaleway host only', async () => {
      const projectId = '78E655B5-feb0-417c-bb3f-8c448bd0e8da'
      queueTableRows(schemaMock.workspaceBYOKKeys, [{ keyCount: 0 }])

      await POST(
        createMockRequest('POST', { providerId: 'scaleway', apiKey: 'scw-key', projectId }),
        routeContext
      )

      expect(dbChainMockFns.values.mock.calls[0]?.[0]).toMatchObject({
        providerId: 'scaleway',
        baseUrl: 'https://api.scaleway.ai/78e655b5-feb0-417c-bb3f-8c448bd0e8da/v1',
      })
    })

    it.each([
      ['a malformed Project ID', { providerId: 'scaleway', projectId: 'x@evil.example' }],
      [
        'a Project ID on another provider',
        { providerId: 'openai', projectId: '78e655b5-feb0-417c-bb3f-8c448bd0e8da' },
      ],
    ])('refuses %s', async (_label, body) => {
      const res = await POST(createMockRequest('POST', { apiKey: 'key', ...body }), routeContext)

      expect(res.status).toBe(400)
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
    })

    it('refuses a second LiteLLM endpoint, since entries name different servers', async () => {
      queueTableRows(schemaMock.workspaceBYOKKeys, [{ keyCount: 1 }])

      const res = await POST(
        createMockRequest('POST', { providerId: 'litellm', baseUrl: 'https://93.184.216.34' }),
        routeContext
      )

      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain('one endpoint')
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
      expect(mockEncryptSecret).not.toHaveBeenCalled()
    })
  })
})
