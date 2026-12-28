import { AuditAction, AuditResourceType } from '@sim/audit'
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  organization,
  organizationMcpSource,
} from '@sim/db/schema'
import { and, asc, eq, gt, inArray, isNotNull } from 'drizzle-orm'
import { defineOperation } from '@/lib/core/application'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { sameResourceScopeCondition } from '@/lib/core/resource-scope.server'
import { buildCredentialGroupOAuthStartUrl } from '@/lib/credential-groups/connect-url'
import { lockCredentialGroupEnrollmentLifecycle } from '@/lib/credential-groups/enrollments'
import { revokeCredentialGroupEnrollmentLinks } from '@/lib/credential-groups/links'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { createViewerCredentialGroupEnrollment } from '@/lib/credential-groups/self-enrollment'
import {
  startViewerCredentialGroupMcpOAuth,
  startViewerCredentialGroupOAuth,
} from '@/lib/credential-groups/self-enrollment-oauth'
import { defineAuthorizedCredentialUserUseCase } from '@/lib/credentials/application/authorized-user-use-case'
import { connectableCustomMcpServerIds } from '@/lib/custom-mcp/account'
import {
  CUSTOM_MCP_DISCONNECT_EVENT,
  type CustomMcpDisconnectPayload,
} from '@/lib/custom-mcp/disconnect-event'
import type { DbOrTx } from '@/lib/db/types'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { evictMcpServerConnections } from '@/lib/mcp/connection-pool'

/** Contributors retain control of their own grants even without organization or workspace membership. */
const personalOrganizationAccountOperations = {
  /**
   * permission-group-exempt: Contributors retain control of their own grants after organization membership ends.
   */
  list: defineOperation({
    id: 'organization_accounts.personal.list',
    principalKinds: ['session'],
    capability: 'none',
  }),
  /**
   * permission-group-exempt: Contributors retain control of their own grants after organization membership ends.
   */
  reconnect: defineOperation({
    id: 'organization_accounts.personal.reconnect',
    principalKinds: ['session'],
    capability: 'none',
  }),
  /**
   * permission-group-exempt: Contributors retain control of their own grants after organization membership ends.
   */
  disconnect: defineOperation({
    id: 'organization_accounts.personal.disconnect',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const

function ownAccounts(
  userId: string,
  input: { credentialId?: string; cursor?: string },
  executor: DbOrTx = db
) {
  return executor
    .select({
      credentialId: credential.id,
      displayName: credential.displayName,
      providerId: credential.providerId,
      type: credential.type,
      status: credential.managedOauthStatus,
      organizationId: organization.id,
      organizationName: organization.name,
      groupId: credentialGroup.id,
      groupStatus: credentialGroup.status,
      enrollmentId: credentialGroupEnrollment.id,
      enrollmentStatus: credentialGroupEnrollment.status,
      optionId: credential.credentialGroupOptionId,
      mcpProvider: mcpServers.managedConnectorId,
      mcpServerId: credential.mcpServerId,
      mcpServerName: mcpServers.name,
      sourceIconUrl: organizationMcpSource.iconUrl,
    })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .innerJoin(organization, eq(organization.id, credentialGroup.organizationId))
    .leftJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .leftJoin(organizationMcpSource, eq(organizationMcpSource.mcpServerId, mcpServers.id))
    .where(
      and(
        eq(credentialGroupEnrollment.userId, userId),
        sameResourceScopeCondition(credential, credentialGroup),
        isNotNull(credential.organizationId),
        inArray(credential.type, ['managed_oauth', 'managed_mcp']),
        input.credentialId ? eq(credential.id, input.credentialId) : undefined,
        input.cursor ? gt(credential.id, input.cursor) : undefined
      )
    )
    .orderBy(asc(credential.id))
    .limit(input.credentialId ? 1 : 51)
}

export const listPersonalOrganizationAccounts = defineAuthorizedCredentialUserUseCase({
  operation: personalOrganizationAccountOperations.list,
  async execute({ principal, input }: { principal: SessionPrincipal; input: { cursor?: string } }) {
    const rows = await ownAccounts(principal.userId, input)
    const page = rows.slice(0, 50)
    const connectable = await connectableCustomMcpServerIds(
      principal.userId,
      page.flatMap((row) =>
        row.mcpServerId && row.mcpProvider === CUSTOM_MCP_CONNECTOR_ID ? [row.mcpServerId] : []
      )
    )
    return {
      accounts: page.map((row) => {
        const providerId = row.type === 'managed_mcp' ? row.mcpProvider : row.providerId
        if (!providerId || !row.status)
          throw new Error('Organization account identity is incomplete')
        return {
          credentialId: row.credentialId,
          displayName: row.displayName,
          providerId,
          ...(row.mcpProvider === CUSTOM_MCP_CONNECTOR_ID && row.mcpServerName
            ? { providerName: row.mcpServerName, providerIconUrl: row.sourceIconUrl }
            : {}),
          kind: row.type === 'managed_mcp' ? ('mcp' as const) : ('oauth' as const),
          status: row.status,
          organizationId: row.organizationId,
          organizationName: row.organizationName,
          enrollmentStatus: row.enrollmentStatus,
          canReconnect:
            row.groupStatus === 'active' &&
            row.enrollmentStatus !== 'revoked' &&
            (row.mcpProvider !== CUSTOM_MCP_CONNECTOR_ID ||
              (row.mcpServerId !== null && connectable.has(row.mcpServerId))),
        }
      }),
      nextCursor: rows.length > 50 ? page.at(-1)!.credentialId : null,
    }
  },
})

export const reconnectPersonalOrganizationAccount = defineAuthorizedCredentialUserUseCase({
  operation: personalOrganizationAccountOperations.reconnect,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: { credentialId: string; oauthCompletionId?: string }
  }) {
    const [account] = await ownAccounts(principal.userId, input)
    if (!account) throw new OrchestrationError('not_found', 'Connected account not found')
    if (account.mcpServerId && account.mcpProvider === CUSTOM_MCP_CONNECTOR_ID) {
      const connectable = await connectableCustomMcpServerIds(principal.userId, [
        account.mcpServerId,
      ])
      if (!connectable.has(account.mcpServerId))
        throw new OrchestrationError('forbidden', 'This source is not available')
      await requireOrganizationSearchAvailable(account.organizationId)
    }
    if (account.groupStatus !== 'active' || account.enrollmentStatus === 'revoked')
      throw new OrchestrationError(
        'forbidden',
        'An organization admin must restore your access before you reconnect'
      )
    if (
      !(await isScopedCredentialGroupsAvailable({
        kind: 'organization',
        organizationId: account.organizationId,
      }))
    )
      throw new OrchestrationError('forbidden', 'Organization connected accounts are unavailable')
    if (input.oauthCompletionId) {
      const connection = {
        organizationId: account.organizationId,
        userId: principal.userId,
        credentialGroupId: account.groupId,
        completionId: input.oauthCompletionId,
        origin: 'integrations' as const,
      }
      return runWithOutboundOrganization(account.organizationId, () => {
        if (account.type === 'managed_oauth' && account.optionId) {
          return startViewerCredentialGroupOAuth({
            ...connection,
            optionId: account.optionId,
            connectionIntent: { kind: 'reconnect', credentialId: account.credentialId },
          })
        }
        if (account.type === 'managed_mcp' && account.mcpServerId) {
          return startViewerCredentialGroupMcpOAuth({
            ...connection,
            mcpServerId: account.mcpServerId,
            connectionIntent: { kind: 'reconnect', credentialId: account.credentialId },
          })
        }
        throw new OrchestrationError('not_found', 'This account provider is no longer available')
      })
    }
    const { invitationLink, invitationToken } = await createViewerCredentialGroupEnrollment({
      organizationId: account.organizationId,
      credentialGroupId: account.groupId,
      userId: principal.userId,
    })
    const url = new URL(invitationLink)
    if (account.optionId) {
      url.searchParams.set('optionId', account.optionId)
      url.searchParams.set('origin', 'accounts')
    }
    return {
      invitationLink: url.toString(),
      ...(account.type === 'managed_oauth' && account.optionId
        ? {
            authorizationUrl: buildCredentialGroupOAuthStartUrl({
              invitationToken,
              optionId: account.optionId,
              origin: 'accounts',
            }),
          }
        : {}),
    }
  },
})

export const disconnectPersonalOrganizationAccount = defineAuthorizedCredentialUserUseCase({
  operation: personalOrganizationAccountOperations.disconnect,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: { credentialId: string }
  }) {
    const [account] = await ownAccounts(principal.userId, input)
    if (!account) throw new OrchestrationError('not_found', 'Connected account not found')
    await db.transaction(async (tx) => {
      await lockCredentialGroupEnrollmentLifecycle(tx, account.enrollmentId)
      const [current] = await ownAccounts(principal.userId, input, tx)
      if (!current || current.enrollmentId !== account.enrollmentId)
        throw new OrchestrationError('not_found', 'Connected account not found')
      const now = new Date()
      await tx
        .update(credential)
        .set({ managedOauthStatus: 'revoked', revokedAt: now, updatedAt: now })
        .where(eq(credential.id, current.credentialId))
      await revokeCredentialGroupEnrollmentLinks(tx, current.enrollmentId, now)
      if (current.mcpServerId && current.mcpProvider === CUSTOM_MCP_CONNECTOR_ID)
        await enqueueOutboxEvent<CustomMcpDisconnectPayload>(tx, CUSTOM_MCP_DISCONNECT_EVENT, {
          serverId: current.mcpServerId,
          credentialId: current.credentialId,
        })
    })
    return {
      success: true as const,
      credentialId: account.credentialId,
      organizationId: account.organizationId,
      managedMcp: account.type === 'managed_mcp',
    }
  },
  projectAudit: ({ input, result }) => ({
    workspaceId: null,
    action: AuditAction.CREDENTIAL_UPDATED,
    resourceType: AuditResourceType.CREDENTIAL,
    resourceId: input.credentialId,
    description: 'Disconnected own organization account',
    metadata: { organizationId: result.organizationId },
  }),
  afterSuccess: async ({ result }) => {
    if (result.managedMcp)
      await evictMcpServerConnections(
        result.credentialId,
        'contributor disconnected organization account'
      )
  },
})
