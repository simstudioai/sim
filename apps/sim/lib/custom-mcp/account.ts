import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  member,
  organizationMcpSource,
  organizationMcpTool,
  organizationSearchIntegration,
  user,
} from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { AssistantToolPermissionScope } from '@/lib/assistant-actions/types'
import { sameResourceScopeCondition } from '@/lib/core/resource-scope.server'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { customMcpSourceKey, type SortedCustomMcpTool } from '@/lib/custom-mcp/tool-policy'
import type { DbOrTx } from '@/lib/db/types'

/** The approval row that turns this source on. */
const approvalJoin = and(
  eq(organizationSearchIntegration.organizationId, organizationMcpSource.organizationId),
  eq(
    organizationSearchIntegration.connectorType,
    sql`${customMcpSourceKey('')} || ${organizationMcpSource.id}`
  )
)

/**
 * The custom servers among these that the person may sign in to now: ones an admin turned on, and
 * for an organization admin also ones still being set up.
 */
export async function connectableCustomMcpServerIds(
  userId: string,
  serverIds: string[],
  executor: DbOrTx = db
): Promise<ReadonlySet<string>> {
  if (serverIds.length === 0) return new Set()
  const rows = await executor
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .innerJoin(organizationMcpSource, eq(organizationMcpSource.mcpServerId, mcpServers.id))
    .innerJoin(
      member,
      and(
        eq(member.organizationId, organizationMcpSource.organizationId),
        eq(member.userId, userId)
      )
    )
    .leftJoin(organizationSearchIntegration, approvalJoin)
    .where(
      and(
        inArray(mcpServers.id, serverIds),
        eq(mcpServers.managedConnectorId, CUSTOM_MCP_CONNECTOR_ID),
        eq(mcpServers.enabled, true),
        isNull(mcpServers.deletedAt),
        isNotNull(organizationMcpSource.authorizationServer),
        or(
          inArray(member.role, ['owner', 'admin']),
          and(
            eq(organizationSearchIntegration.approved, true),
            isNotNull(organizationMcpSource.setupCompletedAt)
          )
        )
      )
    )
  return new Set(rows.map((row) => row.id))
}

/**
 * A current member's own connection to a custom source, found through their enrollment because an
 * MCP connection records no creator. Returns disconnected accounts too, so their settings stay
 * readable; callers that run a tool check `sourceOn` and `connected`.
 */
export async function loadCustomMcpAccount(
  scope: AssistantToolPermissionScope,
  executor: DbOrTx = db
) {
  const [row] = await executor
    .select({
      credentialId: credential.id,
      displayName: credential.displayName,
      status: credential.managedOauthStatus,
      grantedAt: credential.grantedAt,
      revokedAt: credential.revokedAt,
      oauthConfigVersion: credential.mcpOauthConfigVersion,
      snapshot: credential.mcpTools,
      enrollmentStatus: credentialGroupEnrollment.status,
      groupStatus: credentialGroup.status,
      serverId: mcpServers.id,
      serverEnabled: mcpServers.enabled,
      serverDeletedAt: mcpServers.deletedAt,
      serverOauthConfigVersion: mcpServers.oauthConfigVersion,
      sourceId: organizationMcpSource.id,
      sourceName: mcpServers.name,
      sourceIconUrl: organizationMcpSource.iconUrl,
      setupCompletedAt: organizationMcpSource.setupCompletedAt,
      searchSetup: organizationMcpSource.searchSetup,
      searchSetupRevision: organizationMcpSource.searchSetupRevision,
      role: member.role,
      approved: organizationSearchIntegration.approved,
    })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .innerJoin(user, eq(user.id, credentialGroupEnrollment.userId))
    .innerJoin(
      member,
      and(eq(member.userId, user.id), eq(member.organizationId, scope.organizationId))
    )
    .innerJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .innerJoin(organizationMcpSource, eq(organizationMcpSource.mcpServerId, mcpServers.id))
    .leftJoin(organizationSearchIntegration, approvalJoin)
    .where(
      and(
        eq(credential.id, scope.credentialId),
        eq(credential.organizationId, scope.organizationId),
        eq(credential.type, 'managed_mcp'),
        eq(credentialGroupEnrollment.userId, scope.userId),
        eq(user.emailVerified, true),
        eq(mcpServers.managedConnectorId, CUSTOM_MCP_CONNECTOR_ID),
        eq(mcpServers.credentialGroupId, credentialGroup.id),
        sameResourceScopeCondition(credential, credentialGroup),
        sameResourceScopeCondition(credential, mcpServers)
      )
    )
    .limit(1)
  if (!row?.status) return null
  return {
    credentialId: row.credentialId,
    displayName: row.displayName,
    status: row.status,
    serverId: row.serverId,
    sourceId: row.sourceId,
    sourceName: row.sourceName,
    sourceIconUrl: row.sourceIconUrl,
    oauthConfigVersion: row.oauthConfigVersion,
    grantedAt: row.grantedAt,
    snapshot: row.snapshot ?? [],
    searchSetup: row.searchSetup,
    searchSetupRevision: row.searchSetupRevision,
    /** An organization admin may try a source's tools while setting it up. */
    adminCanTry: isOrgAdminRole(row.role) && row.serverEnabled && !row.serverDeletedAt,
    /** Admins switch a source with its approval row; a source with no row was never turned on. */
    sourceOn:
      row.approved === true &&
      row.setupCompletedAt !== null &&
      row.serverEnabled &&
      !row.serverDeletedAt,
    connected:
      row.status === 'active' &&
      !row.revokedAt &&
      row.grantedAt !== null &&
      row.groupStatus === 'active' &&
      ['in_progress', 'completed'].includes(row.enrollmentStatus) &&
      row.oauthConfigVersion === row.serverOauthConfigVersion,
  }
}

/** The tools an admin has added, by name. A tool that is absent allows nothing. */
export async function loadSortedCustomMcpTools(
  sourceId: string,
  executor: DbOrTx = db
): Promise<Map<string, SortedCustomMcpTool>> {
  const rows = await executor
    .select()
    .from(organizationMcpTool)
    .where(eq(organizationMcpTool.sourceId, sourceId))
  return new Map(rows.map((row) => [row.name, row]))
}

/** Tells admins the setup a live search just used no longer fits the source. The first report stays. */
export async function reportBrokenSearchSetup(
  sourceId: string,
  revision: number,
  reason: 'input_rejected' | 'result_fields_missing'
) {
  await db
    .update(organizationMcpSource)
    .set({ searchSetupBrokenAt: new Date(), searchSetupBrokenReason: reason })
    .where(
      and(
        eq(organizationMcpSource.id, sourceId),
        eq(organizationMcpSource.searchSetupRevision, revision),
        isNotNull(organizationMcpSource.searchSetup),
        isNull(organizationMcpSource.searchSetupBrokenAt)
      )
    )
}
