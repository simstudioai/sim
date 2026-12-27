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
import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { CustomSearchProblem } from '@/lib/api/contracts/custom-search-setup'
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
 * for an organization admin also ones still being set up. Looks in every organization they belong to
 * unless given one.
 */
export async function connectableCustomMcpServerIds(
  userId: string,
  serverIds: string[],
  executor: DbOrTx = db,
  organizationId?: string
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
        organizationId ? eq(organizationMcpSource.organizationId, organizationId) : undefined,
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

/** Far more connections than one person has; each source allows one. */
const ACCOUNT_LIMIT = 100

export type CustomMcpAccount = Awaited<ReturnType<typeof ownAccounts>>[number]

/**
 * A current member's own connections to custom sources, found through their enrollment because an
 * MCP connection records no creator.
 */
async function ownAccounts(
  scope: Pick<AssistantToolPermissionScope, 'organizationId' | 'userId'>,
  only: SQL | undefined,
  executor: DbOrTx
) {
  const rows = await executor
    .select({
      credentialId: credential.id,
      displayName: credential.displayName,
      status: credential.managedOauthStatus,
      grantedAt: credential.grantedAt,
      toolsRefreshedAt: credential.mcpToolsRefreshedAt,
      revokedAt: credential.revokedAt,
      oauthConfigVersion: credential.mcpOauthConfigVersion,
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
        only,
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
    .orderBy(asc(credential.id))
    .limit(ACCOUNT_LIMIT)
  return rows.flatMap(({ status, ...row }) => {
    if (!status) return []
    return [
      {
        credentialId: row.credentialId,
        displayName: row.displayName,
        status,
        serverId: row.serverId,
        sourceId: row.sourceId,
        sourceName: row.sourceName,
        sourceIconUrl: row.sourceIconUrl,
        oauthConfigVersion: row.oauthConfigVersion,
        grantedAt: row.grantedAt,
        toolsRefreshedAt: row.toolsRefreshedAt,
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
          status === 'active' &&
          !row.revokedAt &&
          row.grantedAt !== null &&
          row.groupStatus === 'active' &&
          ['in_progress', 'completed'].includes(row.enrollmentStatus) &&
          row.oauthConfigVersion === row.serverOauthConfigVersion,
      },
    ]
  })
}

/**
 * One of the person's own connections. Returns disconnected accounts too, so their settings stay
 * readable; callers that run a tool check `sourceOn` and `connected`.
 */
export async function loadCustomMcpAccount(
  scope: AssistantToolPermissionScope,
  executor: DbOrTx = db
): Promise<CustomMcpAccount | null> {
  const [account] = await ownAccounts(scope, eq(credential.id, scope.credentialId), executor)
  return account ?? null
}

/** The person's own connections to sources an admin approved and set up for Search. */
export async function listSearchableCustomMcpAccounts(organizationId: string, userId: string) {
  return ownAccounts(
    { organizationId, userId },
    and(
      inArray(credential.managedOauthStatus, ['active', 'needs_reauth']),
      isNull(credential.revokedAt),
      isNotNull(organizationMcpSource.searchSetup),
      eq(organizationSearchIntegration.approved, true)
    ),
    db
  )
}

/** The person's own working connections to sources that are on, or to one of them. */
export async function listUsableCustomMcpAccounts(
  organizationId: string,
  userId: string,
  sourceId?: string
) {
  const accounts = await ownAccounts(
    { organizationId, userId },
    and(
      eq(credential.managedOauthStatus, 'active'),
      eq(organizationSearchIntegration.approved, true),
      sourceId ? eq(organizationMcpSource.id, sourceId) : undefined
    ),
    db
  )
  return accounts.filter((account) => account.sourceOn && account.connected)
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
  reason: CustomSearchProblem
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
