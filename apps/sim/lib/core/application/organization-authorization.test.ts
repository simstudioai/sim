import type { OAuthAccessTokenPrincipal, OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'

const mocks = {
  membership: vi.fn(),
  config: permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization,
}
const principal = createSessionPrincipal({ userId: 'member', sessionId: 'session' })
const operation = defineOrganizationOperation({
  id: 'search.read',
  contentDelivery: 'none',
  minimumRole: 'member',
  principalKinds: ['session', 'personal_api_key', 'oauth_access_token', 'organization_delegated'],
  oauthScope: 'api:read',
  delegationAudience: 'sim:knowledge',
  delegatedServices: ['copilot'],
  capability: 'knowledge.use',
})
const delegated: OrganizationDelegatedPrincipal = {
  kind: 'organization_delegated',
  organizationId: 'org',
  subjectUserId: 'member',
  serviceId: 'copilot',
  userIsActing: true,
  delegationId: 'delegation',
  audience: 'sim:knowledge',
  issuedAt: new Date('2020-01-01'),
  expiresAt: new Date('2099-01-01'),
  resourceScope: { chatId: 'chat' },
}
const oauth: OAuthAccessTokenPrincipal = {
  kind: 'oauth_access_token',
  userId: 'member',
  tokenId: 'token',
  clientId: 'client',
  scopes: ['api:read'],
  expiresAt: new Date('2099-01-01'),
}

beforeEach(() => {
  mocks.membership.mockResolvedValue([{ role: 'member' }])
  mocks.config.mockResolvedValue(null)
  const query = { from: vi.fn(), where: vi.fn(), limit: mocks.membership }
  query.from.mockReturnValue(query)
  query.where.mockReturnValue(query)
  vi.mocked(db.select).mockReturnValue(query as ReturnType<typeof db.select>)
})

describe('organization operation authorization', () => {
  it.each([
    { allowedOAuthApps: ['https://partner.example'], allowed: true },
    { allowedOAuthApps: ['claude'], allowed: false },
  ])(
    'judges an OAuth token by its app against $allowedOAuthApps',
    async ({ allowedOAuthApps, allowed }) => {
      mocks.config.mockResolvedValue({ ...DEFAULT_PERMISSION_GROUP_CONFIG, allowedOAuthApps })
      mocks.membership
        .mockResolvedValueOnce([{ role: 'member' }])
        .mockResolvedValueOnce([{ redirectUris: ['https://partner.example/cb'] }])
      const result = authorizeOrganizationOperation(oauth, operation, { organizationId: 'org' })
      if (allowed) await expect(result).resolves.toBeDefined()
      else await expect(result).rejects.toMatchObject({ capability: 'oauth_apps.client' })
    }
  )

  it('rechecks a transaction member role on its own executor and locks it', async () => {
    const query = {
      from: vi.fn(),
      where: vi.fn(),
      for: vi.fn(),
      limit: vi.fn().mockResolvedValue([{ role: 'member' }]),
    }
    query.from.mockReturnValue(query)
    query.where.mockReturnValue(query)
    query.for.mockReturnValue(query)
    const select = vi.fn().mockReturnValue(query)
    const executor = new Proxy(db, {
      get: (target, key, receiver) =>
        key === 'select' ? select : Reflect.get(target, key, receiver),
    })
    const review = defineOrganizationOperation({
      id: 'access_requests.resolve',
      minimumRole: 'admin',
      principalKinds: ['session'],
      /** permission-group-exempt: review must remain reachable when a requested capability is denied. */
      capability: 'none',
    })
    await expect(
      authorizeOrganizationOperation(
        principal,
        review,
        { organizationId: 'org' },
        { executor, forUpdate: true }
      )
    ).rejects.toThrow('Organization administrator access is required')
    expect(query.for).toHaveBeenCalledExactlyOnceWith('update')
    expect(db.select).not.toHaveBeenCalled()
    expect(mocks.config).not.toHaveBeenCalled()
  })
  it('does not acquire another pooled connection for capability-exempt session authorization', async () => {
    const review = defineOrganizationOperation({
      id: 'access_requests.list_mine',
      minimumRole: 'member',
      principalKinds: ['session'],
      /** permission-group-exempt: own request history is available independently of capability restrictions. */
      capability: 'none',
    })
    await expect(
      authorizeOrganizationOperation(principal, review, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: principal.userId })
    expect(mocks.config).not.toHaveBeenCalled()
  })
  it('admits Slack delegation only when the operation explicitly allows that service', async () => {
    const issuedAt = new Date()
    const slack: OrganizationDelegatedPrincipal = {
      ...delegated,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
      serviceId: 'slack-search',
      resourceScope: { installationId: 'installation', eventId: 'event' },
    }
    await expect(
      authorizeOrganizationOperation(slack, operation, { organizationId: 'org' })
    ).rejects.toThrow('delegation')
    expect(mocks.membership).not.toHaveBeenCalled()
    const search = defineOrganizationOperation({
      ...operation,
      delegatedServices: ['copilot', 'slack-search'],
    })
    await expect(
      authorizeOrganizationOperation(slack, search, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: 'member' })
    mocks.membership.mockResolvedValue([])
    await expect(
      authorizeOrganizationOperation(slack, search, { organizationId: 'org' })
    ).rejects.toThrow('Organization not found')
  })
  it('requires an explicit service policy whenever an organization delegation is allowed', () => {
    expect(() => defineOrganizationOperation({ ...operation, delegatedServices: [] })).toThrow(
      'delegated services'
    )
  })
  it('requires consent and current membership for OAuth organization reads', async () => {
    await expect(
      authorizeOrganizationOperation(oauth, operation, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: 'member', role: 'member' })
    mocks.membership.mockResolvedValue([])
    await expect(
      authorizeOrganizationOperation(oauth, operation, { organizationId: 'org' })
    ).rejects.toThrow('Organization not found')
  })
  it.each([{ scopes: [] }, { expiresAt: new Date('2020-01-01') }])(
    'refuses insufficient or expired OAuth grants before membership lookup',
    async (override) => {
      await expect(
        authorizeOrganizationOperation({ ...oauth, ...override }, operation, {
          organizationId: 'org',
        })
      ).rejects.toThrow()
      expect(mocks.membership).not.toHaveBeenCalled()
    }
  )
  it('leaves OAuth clients to OAuth App Access when only personal API keys are withheld', async () => {
    mocks.config.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      disablePersonalApiKeys: true,
    })
    await expect(
      authorizeOrganizationOperation(oauth, operation, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: 'member' })
  })
  it('applies the CLI restriction to CLI tokens without refusing unrelated OAuth clients', async () => {
    mocks.config.mockResolvedValue({ ...DEFAULT_PERMISSION_GROUP_CONFIG, disableCliAccess: true })
    await expect(
      authorizeOrganizationOperation({ ...oauth, clientId: SIM_CLI_CLIENT_ID }, operation, {
        organizationId: 'org',
      })
    ).rejects.toThrow()
    await expect(
      authorizeOrganizationOperation(oauth, operation, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: 'member' })
  })
  it.each(['client', SIM_CLI_CLIENT_ID])(
    'rechecks OAuth app access for existing %s grants on organization reads',
    async (clientId) => {
      await expect(
        authorizeOrganizationOperation({ ...oauth, clientId }, operation, { organizationId: 'org' })
      ).resolves.toMatchObject({ userId: 'member' })
      mocks.config.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableOAuthAppAccess: true,
      })
      await expect(
        authorizeOrganizationOperation({ ...oauth, clientId }, operation, { organizationId: 'org' })
      ).rejects.toThrow('OAuth app access')
    }
  )
  it.each([
    principal,
    { kind: 'personal_api_key' as const, userId: 'member', keyId: 'key', access: 'write' as const },
    delegated,
  ])('keeps $kind access independent of the OAuth app restriction', async (caller) => {
    mocks.config.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      disableOAuthAppAccess: true,
    })
    await expect(
      authorizeOrganizationOperation(caller, operation, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: 'member' })
  })
  it('does not let read-only OAuth consent perform an administrator write', async () => {
    mocks.membership.mockResolvedValue([{ role: 'admin' }])
    const write = defineOrganizationOperation({
      ...operation,
      oauthScope: 'api:write',
      minimumRole: 'admin',
    })
    await expect(
      authorizeOrganizationOperation(oauth, write, { organizationId: 'org' })
    ).rejects.toThrow('api:write')
    expect(mocks.membership).not.toHaveBeenCalled()
  })
  it('allows a current organization member without a workspace lookup', async () => {
    await expect(
      authorizeOrganizationOperation(principal, operation, { organizationId: 'org' })
    ).resolves.toMatchObject({ userId: 'member', role: 'member' })
    expect(mocks.membership).toHaveBeenCalledOnce()
  })
  it('denies a removed member before reading organization capability settings', async () => {
    mocks.membership.mockResolvedValue([])
    await expect(
      authorizeOrganizationOperation(principal, operation, { organizationId: 'org' })
    ).rejects.toThrow('Organization not found')
    expect(mocks.config).not.toHaveBeenCalled()
  })
  it('requires an administrator for source configuration', async () => {
    const configure = defineOrganizationOperation({
      id: 'source.configure',
      minimumRole: 'admin',
      principalKinds: ['session'],
      capability: 'knowledge.use',
    })
    await expect(
      authorizeOrganizationOperation(principal, configure, { organizationId: 'org' })
    ).rejects.toThrow('administrator')
  })
  it('never accepts a workspace key as organization authority', async () => {
    await expect(
      authorizeOrganizationOperation(
        { kind: 'workspace_api_key', keyId: 'key', access: 'write', workspaceId: 'org' },
        operation,
        { organizationId: 'org' }
      )
    ).rejects.toThrow('Principal kind')
    expect(mocks.membership).not.toHaveBeenCalled()
  })
  it.each([
    { organizationId: 'other' },
    { audience: 'sim:files' },
    { expiresAt: new Date('2020-01-01') },
    { issuedAt: new Date('2099-01-01') },
  ])('rejects invalid delegated scope before loading member grants', async (override) => {
    await expect(
      authorizeOrganizationOperation({ ...delegated, ...override }, operation, {
        organizationId: 'org',
      })
    ).rejects.toThrow('delegation')
    expect(mocks.membership).not.toHaveBeenCalled()
  })
  it('rechecks the original subject on every delegated read', async () => {
    await authorizeOrganizationOperation(delegated, operation, { organizationId: 'org' })
    mocks.membership.mockResolvedValue([])
    await expect(
      authorizeOrganizationOperation(delegated, operation, { organizationId: 'org' })
    ).rejects.toThrow('Organization not found')
  })
})
