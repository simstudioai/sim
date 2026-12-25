import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  copilotRequestPrincipal,
  markCopilotRequest,
} from '@/lib/api/server/routes/copilot-request'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import { auditLogOperations } from '@/ee/audit-logs/application/operations'

vi.unmock('@sim/db/schema')
vi.unmock('drizzle-orm')

const hoisted = vi.hoisted(() => ({
  resolveAccess: vi.fn(),
  resolveDefaultOrganization: vi.fn(),
  decodeAuditLogCursor: vi.fn(),
  queryAuditLogs: vi.fn(),
}))

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

vi.mock('@/ee/audit-logs/lib/authorization', () => ({
  resolveEnterpriseAuditAccess: hoisted.resolveAccess,
  resolveDefaultAuditOrganization: hoisted.resolveDefaultOrganization,
}))

vi.mock('@/lib/audit-logs/query', () => ({
  decodeAuditLogCursor: hoisted.decodeAuditLogCursor,
  queryAuditLogs: hoisted.queryAuditLogs,
}))

vi.mock('@sim/audit', () => auditMock)

import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { getAuditLog } from '@/ee/audit-logs/application/get-audit-log'
import { listAuditLogs } from '@/ee/audit-logs/application/list-audit-logs'

const mocks = {
  ...hoisted,
  organizationConfig: permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization,
  loadWorkspace: workspaceContextMockFns.mockResolveActiveWorkspaceApplicationContext,
  resolvePermission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  recordAudit: auditMockFns.mockRecordAudit,
}

const sessionPrincipal = createSessionPrincipal({ userId: 'admin-1' })
const workspacePrincipal = createWorkspaceApiKeyPrincipal()
const listInput = {
  organizationId: 'organization-1',
  includeDeparted: false,
  filters: {},
  limit: 50,
}

describe('audit-log application use cases', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.organizationConfig.mockResolvedValue(null)
    organizationMembershipMockFns.mockGetUserOrganization.mockResolvedValue({
      organizationId: 'organization-1',
      role: 'member',
      memberId: 'member-1',
    })
    mocks.resolveDefaultOrganization.mockResolvedValue({
      kind: 'resolved',
      organizationId: 'organization-1',
    })
    mocks.loadWorkspace.mockResolvedValue({
      workspaceId: 'workspace-1',
      workspaceOrganizationId: 'organization-1',
      allowPersonalApiKeys: false,
    })
    mocks.resolvePermission.mockResolvedValue('read')
    mocks.resolveAccess.mockResolvedValue({
      success: true,
      context: { organizationId: 'organization-1', orgMemberIds: ['admin-1'] },
    })
    mocks.decodeAuditLogCursor.mockReturnValue({
      createdAt: '2026-01-01T00:00:00.000Z',
      id: 'audit-1',
    })
    mocks.queryAuditLogs.mockResolvedValue({ data: [], nextCursor: undefined })
  })

  it('preserves enterprise admin authority and pins private audit listing to the selected workspace', async () => {
    const request = createMockRequest({ url: 'https://sim.invalid/api/v2/audit-logs' })
    markCopilotRequest(request, {
      userId: 'admin-1',
      workspaceId: 'workspace-1',
      chatId: 'chat',
      secretAuthority: NO_SECRET_AUTHORITY,
    })
    const principal = copilotRequestPrincipal(request, auditLogOperations.list, listAuditLogs)!
    await listAuditLogs.execute({ principal, input: { ...listInput, organizationId: undefined } })
    expect(mocks.resolveAccess).toHaveBeenCalledWith('admin-1', 'organization-1')
    expect(mocks.resolveDefaultOrganization).not.toHaveBeenCalled()
    expect(mocks.queryAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'organization-1' }),
      { workspaceId: 'workspace-1' },
      50,
      undefined
    )
    mocks.resolveAccess.mockResolvedValueOnce({
      success: false,
      code: 'FORBIDDEN',
      message: 'Admin required',
    })
    await expect(listAuditLogs.execute({ principal, input: listInput })).rejects.toThrow(
      'Admin required'
    )
    expect(mocks.queryAuditLogs).toHaveBeenCalledTimes(1)
  })
  it('rejects forged and foreign-target audit reads before returning organization data', async () => {
    const forged = createCopilotChatPrincipal(
      { userIsActing: true, userId: 'admin-1', workspaceId: 'workspace-1' },
      'sim:audit-logs'
    )
    await expect(
      listAuditLogs.execute({ principal: forged, input: listInput })
    ).rejects.toMatchObject({ code: 'forbidden' })
    const request = createMockRequest({ url: 'https://sim.invalid/api/v2/audit-logs' })
    markCopilotRequest(request, {
      userId: 'admin-1',
      workspaceId: 'workspace-1',
      chatId: 'chat',
      secretAuthority: NO_SECRET_AUTHORITY,
    })
    const principal = copilotRequestPrincipal(request, auditLogOperations.list, listAuditLogs)!
    await expect(
      listAuditLogs.execute({ principal, input: { ...listInput, organizationId: 'other' } })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.queryAuditLogs).not.toHaveBeenCalled()
    expect(mocks.resolveAccess).not.toHaveBeenCalled()
  })
  it('binds an ID-only private detail read to the selected workspace and rechecks access', async () => {
    const request = createMockRequest({ url: 'https://sim.invalid/api/v2/audit-logs/audit-1' })
    markCopilotRequest(request, {
      userId: 'admin-1',
      workspaceId: 'workspace-1',
      chatId: 'chat',
      secretAuthority: NO_SECRET_AUTHORITY,
    })
    const principal = copilotRequestPrincipal(request, auditLogOperations.readDetail, getAuditLog)!
    dbChainMockFns.limit.mockResolvedValueOnce([])
    await expect(
      getAuditLog.execute({ principal, input: { id: 'audit-1' } })
    ).rejects.toMatchObject({ code: 'not_found' })
    const condition = dbChainMockFns.where.mock.calls[0]?.[0]
    const query = new PgDialect().sqlToQuery(condition)
    expect(query.sql).toContain('"audit_log"."organization_id" =')
    expect(query.sql).toContain('"audit_log"."workspace_id" =')
    expect(query.params).toEqual(['audit-1', 'organization-1', 'workspace-1'])
    mocks.resolvePermission.mockResolvedValueOnce(null)
    await expect(
      getAuditLog.execute({ principal, input: { id: 'audit-1' } })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(dbChainMockFns.where).toHaveBeenCalledTimes(1)
  })

  it('rejects workspace keys before organization membership is loaded', async () => {
    await expect(
      listAuditLogs.execute({ principal: workspacePrincipal, input: listInput })
    ).rejects.toMatchObject({ code: 'forbidden' })

    expect(mocks.resolveAccess).not.toHaveBeenCalled()
    expect(mocks.queryAuditLogs).not.toHaveBeenCalled()
  })

  it('rejects an OAuth grant without API access before organization membership is loaded', async () => {
    const principal = {
      kind: 'oauth_access_token',
      userId: 'admin-1',
      clientId: 'client-1',
      tokenId: 'token-1',
      scopes: ['offline_access'],
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
    } as const

    await expect(listAuditLogs.execute({ principal, input: listInput })).rejects.toMatchObject({
      requiredScope: 'api:read',
    })
    expect(mocks.resolveAccess).not.toHaveBeenCalled()
    expect(mocks.resolveDefaultOrganization).not.toHaveBeenCalled()
    expect(mocks.queryAuditLogs).not.toHaveBeenCalled()
  })

  it.each(['sim-cli', 'partner-app'])(
    'rechecks the organization OAuth restriction for an existing %s audit token',
    async (clientId) => {
      const principal = {
        kind: 'oauth_access_token',
        userId: 'admin-1',
        clientId,
        tokenId: 'token-1',
        scopes: ['api:read'],
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      } as const
      await expect(listAuditLogs.execute({ principal, input: listInput })).resolves.toEqual({
        data: [],
        nextCursor: undefined,
      })
      mocks.queryAuditLogs.mockClear()
      mocks.organizationConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableOAuthAppAccess: true,
      })
      await expect(
        listAuditLogs.execute({ principal, input: { ...listInput, organizationId: undefined } })
      ).rejects.toMatchObject({ capability: 'oauth_apps.use' })
      expect(mocks.organizationConfig).toHaveBeenCalledWith(
        'organization-1',
        authenticatedPerson('admin-1')
      )
      expect(mocks.queryAuditLogs).not.toHaveBeenCalled()
    }
  )

  it('refuses an audit token from an OAuth app the group no longer allows', async () => {
    mocks.organizationConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      allowedOAuthApps: [],
    })
    const principal = {
      kind: 'oauth_access_token',
      userId: 'admin-1',
      clientId: 'partner-app',
      tokenId: 'token-1',
      scopes: ['api:read'],
      expiresAt: new Date('2099-01-01T00:00:00Z'),
    } as const
    await expect(
      listAuditLogs.execute({ principal, input: { ...listInput, organizationId: undefined } })
    ).rejects.toMatchObject({ capability: 'oauth_apps.client' })
    expect(mocks.organizationConfig).toHaveBeenCalledWith(
      'organization-1',
      authenticatedPerson('admin-1')
    )
    expect(mocks.queryAuditLogs).not.toHaveBeenCalled()
  })

  it('keeps audit sessions and personal API keys independent of the OAuth app restriction', async () => {
    mocks.organizationConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      disableOAuthAppAccess: true,
    })
    await expect(
      listAuditLogs.execute({ principal: sessionPrincipal, input: listInput })
    ).resolves.toBeDefined()
    await expect(
      listAuditLogs.execute({
        principal: createPersonalApiKeyPrincipal({ userId: 'admin-1' }),
        input: listInput,
      })
    ).resolves.toBeDefined()
  })

  it('rejects a malformed cursor instead of restarting at page one', async () => {
    mocks.decodeAuditLogCursor.mockReturnValueOnce(null)

    await expect(
      listAuditLogs.execute({
        principal: sessionPrincipal,
        input: { ...listInput, cursor: 'not-a-cursor' },
      })
    ).rejects.toMatchObject({ code: 'validation', message: 'Invalid audit-log cursor' })

    expect(mocks.queryAuditLogs).not.toHaveBeenCalled()
  })

  it('returns a typed not-found for an entry of another organization', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([])

    await expect(
      getAuditLog.execute({
        principal: sessionPrincipal,
        input: { organizationId: 'organization-1', id: 'audit-1' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })

    const query = new PgDialect().sqlToQuery(dbChainMockFns.where.mock.calls[0]?.[0])
    expect(query.sql).toContain('"audit_log"."organization_id" =')
    expect(query.params).toEqual(['audit-1', 'organization-1'])
  })

  /**
   * The resolver distinguishes four refusals with four different remedies. They
   * share a status and are indistinguishable to a client that cannot branch on
   * prose, so each has to arrive with its own `detailCode`.
   */
  it.each([
    ['ORGANIZATION_MEMBERSHIP_REQUIRED', 'Not a member of the requested organization'],
    ['ORGANIZATION_ADMIN_REQUIRED', 'Organization admin or owner role required'],
    ['ENTERPRISE_PLAN_REQUIRED', 'Active enterprise subscription required'],
    ['AUDIT_LOGS_DISABLED', 'Audit logs are disabled.'],
  ] as const)('carries the %s refusal cause through the use case', async (code, message) => {
    mocks.resolveAccess.mockResolvedValueOnce({ success: false, status: 403, code, message })

    await expect(
      listAuditLogs.execute({ principal: sessionPrincipal, input: listInput })
    ).rejects.toMatchObject({ code: 'forbidden', detailCode: code, message })
  })
})
