import { db } from '@sim/db'
import { member, permissions, user, workspace } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

import {
  authorizeAccessRequestAdministration,
  authorizeAccessRequestScope,
  loadAccessRequestMembership,
} from '@/lib/access-requests/application/authorization'
import { accessRequestOperations } from '@/lib/access-requests/application/operations'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import type { DbOrTx } from '@/lib/db/types'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'

const mocks = {
  effectiveRole: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  config: permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization,
  workspaceConfig: permissionGroupScopeMockFns.mockResolvePermissionGroupConfig,
}

const principal = createSessionPrincipal({ userId: 'person', sessionId: 'session' })
const workspaceScope = { kind: 'workspace' as const, workspaceId: 'workspace' }
const organizationScope = { kind: 'organization' as const, organizationId: 'org' }
const activePerson = { suspendedAt: null, banned: false, banExpires: null }
const canonicalWorkspace = { id: 'workspace', organizationId: 'org', allowPersonalApiKeys: false }
const inFlight = {
  actor: { kind: 'user' as const, userId: 'person' },
  subjectUserId: 'person',
  context: {
    organizationId: 'org',
    workspaceId: 'workspace',
    membershipId: '["membership","grant"]',
    role: 'read' as const,
  },
}

function queueMembership(orgRole: string | null = 'member', grantId: string | null = 'grant') {
  queueTableRows(user, [activePerson])
  queueTableRows(member, orgRole ? [{ id: 'membership', role: orgRole }] : [])
  queueTableRows(permissions, grantId ? [{ id: grantId }] : [])
}

beforeEach(() => {
  resetDbChainMock()
  mocks.workspaceConfig.mockResolvedValue(null)
  mocks.effectiveRole.mockResolvedValue('read')
  mocks.config.mockRejectedValue(new Error('A capability-exempt session must not load config'))
})

describe('access request membership identity', () => {
  it('permits an external member only through an explicit effective workspace grant', async () => {
    queueMembership(null)
    await expect(loadAccessRequestMembership(db, 'person', workspaceScope, 'org')).resolves.toEqual(
      {
        membershipId: '[null,"grant"]',
        role: 'read',
        organizationMemberId: null,
      }
    )
    expect(mocks.effectiveRole).toHaveBeenCalledWith('person', 'workspace', 'org', db, {
      forUpdate: false,
    })
  })

  it('does not substitute organization membership for workspace access', async () => {
    queueMembership('member', null)
    mocks.effectiveRole.mockResolvedValue(null)
    await expect(
      loadAccessRequestMembership(db, 'person', workspaceScope, 'org')
    ).resolves.toBeNull()
  })

  it('does not substitute workspace administrator access for organization membership', async () => {
    queueMembership(null)
    mocks.effectiveRole.mockResolvedValue('admin')
    await expect(
      loadAccessRequestMembership(db, 'person', organizationScope, 'org')
    ).resolves.toBeNull()
    expect(mocks.effectiveRole).not.toHaveBeenCalled()
  })

  it('fails closed on an unknown organization role', async () => {
    queueMembership('billing-admin')
    await expect(
      loadAccessRequestMembership(db, 'person', organizationScope, 'org')
    ).resolves.toBeNull()
  })

  it.each([
    { ...activePerson, suspendedAt: new Date() },
    { ...activePerson, banned: true },
    { ...activePerson, banned: true, banExpires: new Date('2099-01-01') },
  ])('refuses an account that is currently blocked', async (person) => {
    queueTableRows(user, [person])
    await expect(
      loadAccessRequestMembership(db, 'person', workspaceScope, 'org', true)
    ).resolves.toBeNull()
    expect(mocks.effectiveRole).not.toHaveBeenCalled()
    expect(dbChainMockFns.from).toHaveBeenCalledExactlyOnceWith(user)
  })
})

describe('access request scope authorization', () => {
  it('conceals a workspace tenant change before looking up anyone in the new organization', async () => {
    queueTableRows(workspace, [{ ...canonicalWorkspace, organizationId: 'other-org' }])
    await expect(
      authorizeAccessRequestScope(
        principal,
        accessRequestOperations.create,
        workspaceScope,
        undefined,
        db,
        true,
        inFlight
      )
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(dbChainMockFns.from).toHaveBeenCalledExactlyOnceWith(workspace)
    expect(mocks.effectiveRole).not.toHaveBeenCalled()
  })

  it('refuses a recreated explicit grant even when its current role is sufficient', async () => {
    queueTableRows(workspace, [canonicalWorkspace])
    queueMembership('member', 'replacement-grant')
    await expect(
      authorizeAccessRequestScope(
        principal,
        accessRequestOperations.create,
        workspaceScope,
        undefined,
        db,
        true,
        inFlight
      )
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses a recreated organization membership for an in-flight operation', async () => {
    queueMembership('admin')
    await expect(
      authorizeAccessRequestAdministration(
        principal,
        accessRequestOperations.resolve,
        organizationScope,
        db,
        true,
        {
          actor: { kind: 'user', userId: 'person' },
          actorMembershipId: '["removed-membership",null]',
          context: { organizationId: 'org', workspaceId: null },
        }
      )
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('rechecks administrator authority through the shared organization funnel in a transaction', async () => {
    const executor = { select: db.select } as DbOrTx
    queueMembership('member')
    queueTableRows(member, [{ role: 'member' }])
    await expect(
      authorizeAccessRequestAdministration(
        principal,
        accessRequestOperations.resolve,
        organizationScope,
        executor,
        true
      )
    ).rejects.toThrow('Organization administrator access is required')
    expect(dbChainMockFns.from.mock.calls.filter(([table]) => table === member)).toHaveLength(2)
    expect(mocks.config).not.toHaveBeenCalled()
  })

  it('never authorizes organization review from a workspace-scoped request', async () => {
    await expect(
      authorizeAccessRequestAdministration(
        principal,
        accessRequestOperations.resolve,
        workspaceScope
      )
    ).rejects.toThrow('Organization administrator access is required')
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
  })

  it("refuses Chat on a member's organization-scoped request before any lookup", async () => {
    const chat = createDelegatedPrincipal({
      subjectUserId: 'person',
      workspaceId: 'workspace',
      audience: 'sim:settings',
    })
    await expect(
      authorizeAccessRequestScope(chat, accessRequestOperations.create, organizationScope)
    ).rejects.toMatchObject({ detailCode: 'PRINCIPAL_KIND_NOT_PERMITTED' })
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
  })

  it('conceals an archived or removed workspace before membership lookup', async () => {
    queueTableRows(workspace, [])
    await expect(
      authorizeAccessRequestScope(principal, accessRequestOperations.create, workspaceScope)
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(dbChainMockFns.from).toHaveBeenCalledExactlyOnceWith(workspace)
  })
})

describe('access request credential policy', () => {
  const key = createPersonalApiKeyPrincipal({ userId: 'person', keyId: 'key' })
  const oauth = {
    kind: 'oauth_access_token',
    userId: 'person',
    tokenId: 'token',
    clientId: SIM_CLI_CLIENT_ID,
    scopes: ['api:write'],
    expiresAt: new Date('2099-01-01'),
  } as const

  it.each([key, oauth])(
    'admits $kind in a workspace only through the current human grant',
    async (caller) => {
      mocks.config.mockResolvedValue(null)
      queueTableRows(workspace, [{ ...canonicalWorkspace, allowPersonalApiKeys: true }])
      queueMembership(null)
      await expect(
        authorizeAccessRequestScope(caller, accessRequestOperations.create, workspaceScope)
      ).resolves.toMatchObject({ context: { membershipId: '[null,"grant"]' } })
      expect(mocks.workspaceConfig).toHaveBeenCalled()
    }
  )

  it.each([
    ['disablePersonalApiKeys', key],
    ['disableOAuthAppAccess', oauth],
    ['disableCliAccess', oauth],
  ] as const)(
    'enforces %s even though access requests are capability-exempt',
    async (restriction, caller) => {
      queueTableRows(workspace, [{ ...canonicalWorkspace, allowPersonalApiKeys: true }])
      queueMembership()
      mocks.workspaceConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        [restriction]: true,
      })
      await expect(
        authorizeAccessRequestScope(caller, accessRequestOperations.create, workspaceScope)
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
  )

  it.each([key, oauth])(
    'requires an administrator for organization review with $kind',
    async (caller) => {
      queueMembership('member')
      queueTableRows(member, [{ role: 'member' }])
      mocks.config.mockResolvedValue(null)
      await expect(
        authorizeAccessRequestAdministration(
          caller,
          accessRequestOperations.resolve,
          organizationScope
        )
      ).rejects.toMatchObject({ detailCode: 'ORGANIZATION_ADMIN_REQUIRED' })
    }
  )

  it.each([
    [key, 'disablePersonalApiKeys'],
    [oauth, 'disableOAuthAppAccess'],
  ] as const)(
    'reauthorizes current organization credential restrictions for %o',
    async (caller, restriction) => {
      queueMembership('admin')
      queueTableRows(member, [{ role: 'admin' }])
      mocks.config.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        [restriction]: true,
      })
      await expect(
        authorizeAccessRequestAdministration(
          caller,
          accessRequestOperations.resolve,
          organizationScope
        )
      ).rejects.toMatchObject({ code: 'forbidden' })
      expect(mocks.config).toHaveBeenCalledWith('org', authenticatedPerson('person'), db)
    }
  )
})
