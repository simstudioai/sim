import { member, permissionGroup, permissionGroupWorkspace } from '@sim/db/schema'
import { authMockFns, dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import {
  permissionGroupLocksMock,
  permissionGroupLocksMockFns,
} from '@sim/testing/mocks/permission-group-locks.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import {
  v2ApiKeyAuthModuleMock,
  v2RateLimiterModuleMock,
  v2RouteMocks,
} from '@sim/testing/mocks/v2-route.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class Unauthenticated extends Error {}
  return {
    group: vi.fn(),
    workspaces: vi.fn(),
    groupWorkspaces: vi.fn(),
    Unauthenticated,
  }
})
vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/api/server/routes/v2-api-key-auth', () => v2ApiKeyAuthModuleMock)
vi.mock('@/lib/core/rate-limiter', () => v2RateLimiterModuleMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/permission-groups/locks', () => permissionGroupLocksMock)
vi.mock('@/lib/permission-groups/repository', () => ({
  loadGroupInOrganization: mocks.group,
  getGroupWorkspaces: mocks.groupWorkspaces,
  getWorkspacesForGroups: mocks.workspaces,
  findWorkspacesNotInOrganization: vi.fn().mockResolvedValue([]),
}))

import { dispatchMcpOperation } from '@/lib/api/mcp/dispatch'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { GET as internalList } from '@/app/api/organizations/[id]/permission-groups/route'
import {
  DELETE,
  GET as readGroup,
  PATCH,
} from '@/app/api/v2/organizations/[organizationId]/permission-groups/[groupId]/route'
import { GET, POST } from '@/app/api/v2/organizations/[organizationId]/permission-groups/route'

const { mockAcquirePermissionGroupOrgLock } = permissionGroupLocksMockFns

const principal = createPersonalApiKeyPrincipal({ userId: 'admin-1' })
const admission = {
  allowed: true,
  remaining: 99,
  resetAt: new Date(Date.now() + 60_000),
  retryAfterMs: 0,
}
const group = {
  id: 'group-1',
  organizationId: 'org-1',
  name: 'Restricted',
  description: null,
  config: DEFAULT_PERMISSION_GROUP_CONFIG,
  createdBy: 'admin-1',
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  isDefault: false,
  creatorName: 'Admin',
  creatorEmail: null,
}
const params = { organizationId: 'org-1', groupId: 'group-1' }
const context = createRouteContext(params)
const internalContext = createRouteContext({ id: 'org-1' })
const url = 'http://localhost/api/v2/organizations/org-1/permission-groups'
function request(method = 'GET', query = '', body?: unknown) {
  return new NextRequest(url + query, {
    method,
    headers: {
      'x-api-key': 'key',
      'x-forwarded-for': '127.0.0.1',
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
}
function authorize(role = 'admin') {
  queueTableRows(member, [{ role }])
}

beforeEach(() => {
  resetDbChainMock()
  v2RouteMocks.authenticate.mockResolvedValue({
    principal,
    keyType: 'personal',
    rateLimitSubjectIds: ['key:key-1'],
    rateLimitSubscription: null,
  })
  v2RouteMocks.preauthRate.mockResolvedValue(admission)
  v2RouteMocks.operationRate.mockResolvedValue(admission)
  permissionGroupsResolveMockFns.mockIsOrganizationPermissionRegimeActive.mockResolvedValue(true)
  permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockResolvedValue(null)
  mocks.group.mockResolvedValue(group)
  mocks.groupWorkspaces.mockResolvedValue([{ id: 'workspace-1', name: 'Engineering' }])
  mocks.workspaces.mockResolvedValue(
    new Map([['group-1', [{ id: 'workspace-1', name: 'Engineering' }]]])
  )
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: 'admin-1' },
    session: { id: 'session-1' },
  })
})

describe('permission groups across internal and public surfaces', () => {
  it('preserves public authorization failures over MCP', async () => {
    authorize('member')
    const result = await dispatchMcpOperation(
      { operation: 'getPermissionGroup', params },
      {
        inbound: request(),
        credential: { apiKey: 'key', bearer: null },
        audience: { resource: 'https://mcp.sim.test/mcp', allowUnboundApiTokens: true },
        signal: new AbortController().signal,
      }
    )
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([
      expect.objectContaining({ text: expect.stringContaining('ORGANIZATION_ADMIN_REQUIRED') }),
    ])
    expect(mocks.group).not.toHaveBeenCalled()
  })

  it('conceals unrelated organizations through the public API', async () => {
    const response = await GET(request(), context)
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toMatchObject({
      error: {
        code: 'NOT_FOUND',
        message:
          'Organization not found for this account. Switch to an account that belongs to the organization.',
      },
    })
  })
  it('preserves the internal organization admin refusal', async () => {
    const response = await internalList(request(), internalContext)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: 'Admin permissions required' })
  })
  it('returns a machine-readable same-organization role refusal', async () => {
    authorize('member')
    const response = await GET(request(), context)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({
      error: { details: { code: 'ORGANIZATION_ADMIN_REQUIRED' } },
    })
  })
  it('rejects a workspace key without loading organization data', async () => {
    v2RouteMocks.authenticate.mockResolvedValue({
      principal: createWorkspaceApiKeyPrincipal(),
      keyType: 'workspace',
      rateLimitSubjectIds: ['key:key-1'],
    })
    expect((await GET(request(), context)).status).toBe(403)
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
  })
  it('rejects unknown nested policy keys before authorization', async () => {
    const response = await POST(
      request('POST', '', {
        name: 'Restricted',
        workspaceIds: ['workspace-1'],
        config: { disableClAccess: true },
      }),
      context
    )
    expect(response.status).toBe(400)
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
  })
  it('rejects nonexistent groups within the asserted organization', async () => {
    authorize()
    mocks.group.mockResolvedValue(null)
    expect((await readGroup(request(), context)).status).toBe(404)
    expect(mocks.group).toHaveBeenCalledWith('group-1', 'org-1', expect.anything())
  })
  it('returns conflicts without creating a group', async () => {
    authorize()
    queueTableRows(permissionGroupWorkspace, [
      { groupName: 'Existing', workspaceName: 'Engineering' },
    ])
    const response = await POST(
      request('POST', '', { name: 'Restricted', workspaceIds: ['workspace-1'] }),
      context
    )
    expect(response.status).toBe(409)
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })
  it('patches config using the locked group and preserves omitted values', async () => {
    authorize()
    mocks.group.mockResolvedValue({
      ...group,
      config: { ...DEFAULT_PERMISSION_GROUP_CONFIG, disableOAuthAppAccess: true },
    })
    dbChainMockFns.returning.mockResolvedValueOnce([
      {
        ...group,
        config: {
          ...DEFAULT_PERMISSION_GROUP_CONFIG,
          disableOAuthAppAccess: true,
          disableCliAccess: true,
        },
      },
    ])
    const response = await PATCH(
      request('PATCH', '', { config: { disableCliAccess: true } }),
      context
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      data: { config: { disableOAuthAppAccess: true, disableCliAccess: true } },
    })
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ disableOAuthAppAccess: true, disableCliAccess: true }),
      })
    )
  })
  it('accepts the removed disableLogExport key from older clients, never stores it, and presents it as false', async () => {
    authorize()
    dbChainMockFns.returning.mockResolvedValueOnce([group])
    const response = await PATCH(
      request('PATCH', '', { config: { disableLogExport: true, disableCliAccess: true } }),
      context
    )
    expect(response.status).toBe(200)
    expect((await response.json()).data.config).toHaveProperty('disableLogExport', false)
    const [written] = dbChainMockFns.set.mock.calls[0]
    expect(written.config).toMatchObject({ disableCliAccess: true })
    expect(written.config).not.toHaveProperty('disableLogExport')
  })
  it('neither names nor accepts an unreleased restriction, and never clears one', async () => {
    authorize()
    const config = { ...DEFAULT_PERMISSION_GROUP_CONFIG, disableMeetingRecording: true }
    mocks.group.mockResolvedValue({ ...group, config })
    dbChainMockFns.returning.mockResolvedValueOnce([{ ...group, config }])
    const response = await PATCH(
      request('PATCH', '', { config: { disableCliAccess: true } }),
      context
    )
    expect((await response.json()).data.config).not.toHaveProperty('disableMeetingRecording')
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ disableMeetingRecording: true }),
      })
    )
    const refused = await PATCH(
      request('PATCH', '', { config: { disableMeetingRecording: false } }),
      context
    )
    expect(refused.status).toBe(400)
  })
  it('returns 503 with Retry-After for lock contention', async () => {
    authorize()
    mockAcquirePermissionGroupOrgLock.mockRejectedValueOnce(
      Object.assign(new Error('lock timeout'), { code: '55P03' })
    )
    const response = await DELETE(request('DELETE'), context)
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBeTruthy()
    expect(dbChainMockFns.delete).not.toHaveBeenCalled()
  })
  it('binds cursors to organization, search and sorting but allows a different page size', async () => {
    authorize()
    queueTableRows(permissionGroup, [group, { ...group, id: 'group-2' }])
    const first = await GET(request('GET', '?limit=1&sortBy=name&search=Restr'), context)
    expect(first.status).toBe(200)
    const body = await first.json()
    expect(body.data).toHaveLength(1)
    expect(body.nextCursor).toEqual(expect.any(String))
    for (const query of ['?sortBy=name&search=Other', '?sortBy=name&search=Restr&sortOrder=asc']) {
      expect(
        (
          await GET(
            request('GET', `${query}&cursor=${encodeURIComponent(body.nextCursor)}`),
            context
          )
        ).status
      ).toBe(400)
    }
    expect(
      (
        await GET(
          request('GET', `?sortBy=name&search=Restr&cursor=${encodeURIComponent(body.nextCursor)}`),
          createRouteContext({ organizationId: 'org-2' })
        )
      ).status
    ).toBe(400)
    authorize()
    queueTableRows(permissionGroup, [])
    const last = await GET(
      request(
        'GET',
        `?sortBy=name&search=Restr&limit=2&cursor=${encodeURIComponent(body.nextCursor)}`
      ),
      context
    )
    expect(last.status).toBe(200)
    expect(await last.json()).toEqual({ data: [], nextCursor: null })
    expect(dbChainMockFns.limit).toHaveBeenLastCalledWith(3)
  })
})
