import { queueTableRows, schemaMock } from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  getDetail: vi.fn(),
  getDetails: vi.fn(),
  listCandidates: vi.fn(),
}))

vi.mock('@/lib/workspaces/public-queries', () => ({
  getPublicWorkspaceDetail: hoisted.getDetail,
  getPublicWorkspaceDetails: hoisted.getDetails,
  listPersonalKeyWorkspaceCandidates: hoisted.listCandidates,
}))
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { listPublicWorkspaces } from '@/lib/workspaces/application/list-public-workspaces'

const mocks = {
  ...hoisted,
  resolveConfigs: permissionGroupsResolveMockFns.mockResolveUserPermissionConfigsForWorkspaces,
}

const workspace = (id: string, name: string, day: number) => ({
  id,
  name,
  organizationId: 'org-1',
  createdAt: new Date(`2026-01-${String(day).padStart(2, '0')}T00:00:00Z`),
  updatedAt: new Date(`2026-02-${String(day).padStart(2, '0')}T00:00:00Z`),
})

/** Governs each workspace with the config `configFor` names for it. */
function governWith(configFor: (workspaceId: string) => PermissionGroupConfig | null) {
  mocks.resolveConfigs.mockImplementation(
    async (_userId: string, _organizationId: string, workspaceIds: readonly string[]) =>
      new Map(workspaceIds.map((id) => [id, configFor(id)]))
  )
}

describe('listPublicWorkspaces', () => {
  beforeEach(() => {
    governWith(() => null)
    mocks.getDetail.mockImplementation(async (id: string) => ({
      id,
      name: id,
      color: '#33C482',
      logoUrl: null,
      memberCount: 1,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
    }))
    mocks.getDetails.mockImplementation(async (ids: string[]) => {
      const details = new Map()
      for (const id of [...ids].reverse()) {
        details.set(id, {
          id,
          name: id,
          color: '#33C482',
          logoUrl: null,
          memberCount: 1,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-02T00:00:00Z'),
        })
      }
      return details
    })
  })

  it('filters workspace-specific personal-credential restrictions before pagination', async () => {
    mocks.listCandidates.mockResolvedValue([
      workspace('workspace-a', 'Alpha', 1),
      workspace('workspace-b', 'Beta', 2),
    ])
    governWith((workspaceId) =>
      workspaceId === 'workspace-a'
        ? { ...DEFAULT_PERMISSION_GROUP_CONFIG, disablePersonalApiKeys: true }
        : DEFAULT_PERMISSION_GROUP_CONFIG
    )

    const result = await listPublicWorkspaces.execute({
      principal: createPersonalApiKeyPrincipal(),
      input: { sortBy: 'name', sortOrder: 'asc', limit: 1, offset: 0 },
    })

    expect(result.workspaces.map(({ id }) => id)).toEqual(['workspace-b'])
    expect(result.hasMore).toBe(false)
  })

  it('filters the Sim CLI by each workspace cli capability', async () => {
    mocks.listCandidates.mockResolvedValue([
      workspace('workspace-a', 'Alpha', 1),
      workspace('workspace-b', 'Beta', 2),
    ])
    governWith((workspaceId) =>
      workspaceId === 'workspace-a'
        ? { ...DEFAULT_PERMISSION_GROUP_CONFIG, disableCliAccess: true }
        : DEFAULT_PERMISSION_GROUP_CONFIG
    )

    const result = await listPublicWorkspaces.execute({
      principal: {
        kind: 'oauth_access_token',
        userId: 'user-1',
        clientId: 'sim-cli',
        tokenId: 'token-1',
        scopes: ['api:read'],
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      },
      input: { sortBy: 'name', sortOrder: 'asc', limit: 10, offset: 0 },
    })

    expect(result.workspaces.map(({ id }) => id)).toEqual(['workspace-b'])
  })

  it.each(['sim-cli', 'partner-app'])(
    'filters restricted OAuth workspaces before paginating for %s',
    async (clientId) => {
      mocks.listCandidates.mockResolvedValue(
        ['workspace-a', 'workspace-b'].map((id, index) => workspace(id, id, index + 1))
      )
      governWith((workspaceId) => ({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableOAuthAppAccess: workspaceId === 'workspace-a',
      }))
      const input = { sortBy: 'name', sortOrder: 'asc', limit: 1, offset: 0 } as const
      const result = await listPublicWorkspaces.execute({
        principal: {
          kind: 'oauth_access_token',
          userId: 'user-1',
          clientId,
          tokenId: 'token-1',
          scopes: ['api:read'],
          expiresAt: new Date('2099-01-01T00:00:00Z'),
        },
        input,
      })
      expect(result.workspaces.map(({ id }) => id)).toEqual(['workspace-b'])
      expect(result.hasMore).toBe(false)
      expect(mocks.getDetails).toHaveBeenCalledWith(['workspace-b'])

      const apiKeyResult = await listPublicWorkspaces.execute({
        principal: createPersonalApiKeyPrincipal(),
        input,
      })
      expect(apiKeyResult.workspaces.map(({ id }) => id)).toEqual(['workspace-a'])
      expect(apiKeyResult.hasMore).toBe(true)
    }
  )

  it('omits workspaces whose group does not allow the OAuth app', async () => {
    mocks.listCandidates.mockResolvedValue(
      ['workspace-a', 'workspace-b'].map((id, index) => workspace(id, id, index + 1))
    )
    governWith((workspaceId) => ({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      allowedOAuthApps: workspaceId === 'workspace-a' ? ['claude'] : ['https://partner.example'],
    }))
    const client = [{ redirectUris: ['https://partner.example/cb'] }]
    queueTableRows(schemaMock.oauthClient, client)

    const result = await listPublicWorkspaces.execute({
      principal: {
        kind: 'oauth_access_token',
        userId: 'user-1',
        clientId: 'partner-app',
        tokenId: 'token-1',
        scopes: ['api:read'],
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      },
      input: { sortBy: 'name', sortOrder: 'asc', limit: 10, offset: 0 },
    })

    expect(result.workspaces.map(({ id }) => id)).toEqual(['workspace-b'])
  })

  it('limits a workspace key to its bound active workspace', async () => {
    workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext.mockResolvedValue({
      workspaceId: 'workspace-bound',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: false,
      billedAccountUserId: 'owner-1',
    })

    const result = await listPublicWorkspaces.execute({
      principal: createWorkspaceApiKeyPrincipal({ workspaceId: 'workspace-bound' }),
      input: { sortBy: 'createdAt', sortOrder: 'desc', limit: 50, offset: 0 },
    })

    expect(result.workspaces.map(({ id }) => id)).toEqual(['workspace-bound'])
    expect(mocks.listCandidates).not.toHaveBeenCalled()
  })
})
