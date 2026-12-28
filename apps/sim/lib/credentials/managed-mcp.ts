import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  type ManagedMcpToolSnapshot,
  mcpServers,
} from '@sim/db/schema'
import { and, eq, isNull, ne } from 'drizzle-orm'
import type { WorkspaceAuthorizationContext } from '@/lib/core/application'
import {
  type ResourceScope,
  resourceScopeColumns,
  resourceScopeFromOwner,
} from '@/lib/core/resource-scope'
import {
  resourceScopeCondition,
  sameResourceScopeCondition,
} from '@/lib/core/resource-scope.server'
import { decryptSecretJson, encryptSecret } from '@/lib/core/security/encryption'
import { resolveAccountWrite } from '@/lib/credential-groups/account-rules'
import type { OrganizationCredentialType } from '@/lib/credential-groups/credential-types'
import { lockCredentialGroupEnrollmentLifecycle } from '@/lib/credential-groups/enrollments'
import { liveEnrollmentLinkCondition } from '@/lib/credential-groups/links'
import {
  CUSTOM_MCP_CONNECTOR_ID,
  getManagedMcpConnector,
  managedMcpAccountLimit,
  type ManagedMcpServerConnectorId,
  managedMcpServerConnectorId,
  requireManagedMcpConnectorUrl,
} from '@/lib/credential-groups/managed-mcp-connectors'
import type { ManagedMcpAccountIdentity } from '@/lib/credential-groups/mcp-account-identity'
import type { CredentialGroupConnectionIntent } from '@/lib/credential-groups/oauth-intent'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { enqueueConnectionReconnectNotices } from '@/lib/credentials/reconnect-notice-queue'
import { connectableCustomMcpServerIds } from '@/lib/custom-mcp/account'
import { isSearchProviderEnabled } from '@/lib/knowledge/live/provider-rollout'
import { loadPreregisteredClient } from '@/lib/mcp/oauth/provider'
import { generateManagedMcpConnectionId } from '@/lib/mcp/utils'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

const MANAGED_MCP_TOKEN_SET_TYPE = 'managed-mcp-oauth-token-set' as const
const MANAGED_MCP_TOKEN_SET_VERSION = 1 as const

interface ManagedMcpTokenEnvelope {
  type: typeof MANAGED_MCP_TOKEN_SET_TYPE
  version: typeof MANAGED_MCP_TOKEN_SET_VERSION
  tokens: OAuthTokens
  configurationFingerprint?: string
}

export interface ManagedMcpCredentialApplicationContext extends WorkspaceAuthorizationContext {
  credentialType: OrganizationCredentialType
  organizationId?: string
  credentialId: string
  credentialGroupId: string
  credentialGroupEnrollmentId: string
  mcpServerId: string
  mcpServerName: string
}

export interface ManagedMcpRuntimeCredential {
  credentialType: OrganizationCredentialType
  grantedAt: Date
  oauthConfigVersion: number
  configurationFingerprint?: string
  scope: ResourceScope
  credentialGroupId: string
  credentialId: string
  mcpServerId: string
  mcpServerName: string
  mcpServerUrl: string
  workspaceId: string
  tokenVersion: string
  tokens: OAuthTokens
  /** When the stored access token stops working; null when the server gave no lifetime. */
  accessTokenExpiresAt: Date | null
  tools: ManagedMcpToolSnapshot[]
}

export class ManagedMcpCredentialError extends Error {
  constructor(
    message: string,
    readonly statusCode: 401 | 403 | 404 | 500,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ManagedMcpCredentialError'
  }
}

function isOAuthTokens(value: unknown): value is OAuthTokens {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.access_token === 'string' &&
    candidate.access_token.length > 0 &&
    (candidate.refresh_token === undefined || typeof candidate.refresh_token === 'string') &&
    (candidate.token_type === undefined || typeof candidate.token_type === 'string') &&
    (candidate.expires_in === undefined || typeof candidate.expires_in === 'number')
  )
}

export async function encryptManagedMcpTokens(
  tokens: OAuthTokens,
  configurationFingerprint?: string
): Promise<string> {
  if (!isOAuthTokens(tokens)) throw new ManagedMcpCredentialError('Invalid MCP OAuth tokens', 500)
  const envelope: ManagedMcpTokenEnvelope = {
    type: MANAGED_MCP_TOKEN_SET_TYPE,
    version: MANAGED_MCP_TOKEN_SET_VERSION,
    tokens,
    ...(configurationFingerprint ? { configurationFingerprint } : {}),
  }
  return (await encryptSecret(JSON.stringify(envelope))).encrypted
}

async function decryptManagedMcpEnvelope(encrypted: string): Promise<ManagedMcpTokenEnvelope> {
  try {
    const parsed = await decryptSecretJson(encrypted)
    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid token envelope')
    const envelope = parsed as Record<string, unknown>
    if (
      envelope.type !== MANAGED_MCP_TOKEN_SET_TYPE ||
      envelope.version !== MANAGED_MCP_TOKEN_SET_VERSION ||
      !isOAuthTokens(envelope.tokens) ||
      (envelope.configurationFingerprint !== undefined &&
        (typeof envelope.configurationFingerprint !== 'string' ||
          !/^[a-f0-9]{64}$/.test(envelope.configurationFingerprint)))
    ) {
      throw new Error('Invalid token envelope')
    }
    return {
      type: MANAGED_MCP_TOKEN_SET_TYPE,
      version: MANAGED_MCP_TOKEN_SET_VERSION,
      tokens: envelope.tokens,
      ...(typeof envelope.configurationFingerprint === 'string'
        ? { configurationFingerprint: envelope.configurationFingerprint }
        : {}),
    }
  } catch (error) {
    throw new ManagedMcpCredentialError('Managed MCP credential token data is invalid', 500, {
      cause: error,
    })
  }
}

export async function loadManagedMcpCredentialApplicationContext(
  credentialId: string,
  executingWorkspaceId?: string
): Promise<ManagedMcpCredentialApplicationContext | null> {
  const [row] = await db
    .select({
      credentialId: credential.id,
      workspaceId: credential.workspaceId,
      organizationId: credential.organizationId,
      credentialGroupId: credentialGroup.id,
      credentialGroupEnrollmentId: credentialGroupEnrollment.id,
      mcpServerId: mcpServers.id,
      mcpServerName: mcpServers.name,
      managedConnectorId: mcpServers.managedConnectorId,
    })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .innerJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .where(
      and(
        eq(credential.id, credentialId),
        eq(credential.type, 'managed_mcp'),
        sameResourceScopeCondition(credential, credentialGroup),
        sameResourceScopeCondition(credential, mcpServers),
        eq(mcpServers.credentialGroupId, credentialGroup.id)
      )
    )
    .limit(1)
  if (!row) return null
  const workspaceId = executingWorkspaceId ?? row.workspaceId
  if (!workspaceId) return null
  if (!row.managedConnectorId) {
    throw new Error(`Managed MCP server ${row.mcpServerId} has no connector ID`)
  }
  if (row.managedConnectorId === CUSTOM_MCP_CONNECTOR_ID) return null
  const connector = getManagedMcpConnector(row.managedConnectorId)
  const workspaceContext = await loadActiveWorkspaceApplicationContext(workspaceId)
  if (
    !workspaceContext ||
    (row.organizationId
      ? row.organizationId !== workspaceContext.workspaceOrganizationId
      : row.workspaceId !== workspaceId)
  )
    return null
  return {
    ...row,
    ...workspaceContext,
    credentialType: `mcp:${connector.id}` as const,
    organizationId: row.organizationId ?? undefined,
  }
}

export async function loadManagedMcpRuntimeCredential(
  credentialId: string,
  workspaceId: string
): Promise<ManagedMcpRuntimeCredential> {
  const context = await loadManagedMcpCredentialApplicationContext(credentialId, workspaceId)
  if (!context) throw new ManagedMcpCredentialError('Managed MCP credential not found', 404)
  const scope = resourceScopeFromOwner(
    context.organizationId ? { organizationId: context.organizationId } : { workspaceId }
  )
  return { ...(await loadScopedManagedMcpRuntimeCredential(credentialId, scope)), workspaceId }
}

export async function decryptManagedMcpTokens(encrypted: string): Promise<OAuthTokens> {
  return (await decryptManagedMcpEnvelope(encrypted)).tokens
}

/** The caller authorizes the resource scope; supplying userId also requires their own enrollment. */
export async function loadScopedManagedMcpRuntimeCredential(
  credentialId: string,
  scope: ResourceScope,
  userId?: string
): Promise<Omit<ManagedMcpRuntimeCredential, 'workspaceId'>> {
  const { connectorId, ...runtime } = await loadRuntimeCredential(credentialId, scope, {
    custom: false,
    userId,
  })
  return { ...runtime, credentialType: `mcp:${getManagedMcpConnector(connectorId).id}` }
}

/**
 * A person's own connection to a custom source. It proves only that the connection works: the
 * caller decides whether the person may use it, and every tool call goes through `lib/custom-mcp`.
 */
export async function loadCustomMcpRuntimeCredential(input: {
  credentialId: string
  organizationId: string
  userId: string
}): Promise<Omit<ManagedMcpRuntimeCredential, 'workspaceId' | 'credentialType'>> {
  const { connectorId: _, ...runtime } = await loadRuntimeCredential(
    input.credentialId,
    { kind: 'organization', organizationId: input.organizationId },
    { custom: true, userId: input.userId }
  )
  return runtime
}

async function loadRuntimeCredential(
  credentialId: string,
  scope: ResourceScope,
  { custom, userId }: { custom: boolean; userId?: string }
): Promise<
  Omit<ManagedMcpRuntimeCredential, 'workspaceId' | 'credentialType'> & {
    connectorId: ManagedMcpServerConnectorId
  }
> {
  if (!(await isScopedCredentialGroupsAvailable(scope))) {
    throw new ManagedMcpCredentialError(
      'Managed MCP credentials are not available for this workspace',
      403
    )
  }

  const [row] = await db
    .select({
      credentialId: credential.id,
      workspaceId: credential.workspaceId,
      status: credential.managedOauthStatus,
      encryptedTokens: credential.encryptedOauthTokenSet,
      tools: credential.mcpTools,
      accessTokenExpiresAt: credential.accessTokenExpiresAt,
      oauthConfigVersion: credential.mcpOauthConfigVersion,
      serverOauthConfigVersion: mcpServers.oauthConfigVersion,
      grantedAt: credential.grantedAt,
      enrollmentStatus: credentialGroupEnrollment.status,
      enrollmentUserId: credentialGroupEnrollment.userId,
      groupStatus: credentialGroup.status,
      credentialGroupId: credentialGroup.id,
      linkedCredentialGroupId: mcpServers.credentialGroupId,
      mcpServerId: mcpServers.id,
      mcpServerName: mcpServers.name,
      serverUrl: mcpServers.url,
      managedConnectorId: mcpServers.managedConnectorId,
    })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .innerJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
    .where(
      and(
        eq(credential.id, credentialId),
        resourceScopeCondition(credential, scope),
        eq(credential.type, 'managed_mcp'),
        isNull(credential.revokedAt),
        ...(userId ? [eq(credentialGroupEnrollment.userId, userId)] : []),
        resourceScopeCondition(mcpServers, scope),
        resourceScopeCondition(credentialGroup, scope),
        eq(mcpServers.authType, 'oauth'),
        eq(mcpServers.enabled, true),
        isNull(mcpServers.deletedAt)
      )
    )
    .limit(1)
  if (!row) throw new ManagedMcpCredentialError('Managed MCP credential not found', 404)
  if (!row.managedConnectorId) {
    throw new ManagedMcpCredentialError('Managed MCP connector metadata is missing', 500)
  }
  const connectorId = managedMcpServerConnectorId(row.managedConnectorId)
  if (custom !== (connectorId === CUSTOM_MCP_CONNECTOR_ID))
    throw new ManagedMcpCredentialError('This connection is not available here', 403)
  if (connectorId === 'zoom' && !(await isSearchProviderEnabled('zoom', scope)))
    throw new ManagedMcpCredentialError('Zoom Search is not available for this organization', 403)
  if (!row.serverUrl) throw new ManagedMcpCredentialError('Managed MCP endpoint is missing', 500)
  if (connectorId !== CUSTOM_MCP_CONNECTOR_ID)
    requireManagedMcpConnectorUrl(connectorId, row.serverUrl)
  if (
    row.status !== 'active' ||
    (userId !== undefined && row.enrollmentUserId !== userId) ||
    row.groupStatus !== 'active' ||
    !['in_progress', 'completed'].includes(row.enrollmentStatus) ||
    (scope.kind === 'organization' && !row.enrollmentUserId) ||
    row.oauthConfigVersion !== row.serverOauthConfigVersion ||
    row.linkedCredentialGroupId !== row.credentialGroupId
  ) {
    throw new ManagedMcpCredentialError('Managed MCP credential needs authorization', 401)
  }
  if (!row.encryptedTokens) {
    throw new ManagedMcpCredentialError('Managed MCP credential token data is missing', 500)
  }
  if (!row.tools) throw new ManagedMcpCredentialError('Managed MCP tool metadata is missing', 500)
  if (!row.grantedAt)
    throw new ManagedMcpCredentialError('Managed MCP grant version is missing', 500)
  const envelope = await decryptManagedMcpEnvelope(row.encryptedTokens)
  const client =
    connectorId === 'hubspot' || connectorId === 'zoom'
      ? await loadPreregisteredClient(row.mcpServerId)
      : undefined
  if (envelope.configurationFingerprint !== client?.configurationFingerprint)
    throw new ManagedMcpCredentialError(
      'Managed MCP credential needs authorization after app configuration changed',
      401
    )
  return {
    connectorId,
    configurationFingerprint: envelope.configurationFingerprint,
    credentialId: row.credentialId,
    oauthConfigVersion: row.serverOauthConfigVersion,
    credentialGroupId: row.credentialGroupId,
    scope,
    mcpServerId: row.mcpServerId,
    mcpServerName: row.mcpServerName,
    mcpServerUrl: row.serverUrl,
    tokenVersion: row.encryptedTokens,
    grantedAt: row.grantedAt,
    tokens: envelope.tokens,
    accessTokenExpiresAt: row.accessTokenExpiresAt,
    tools: row.tools,
  }
}

export async function persistManagedMcpCredential(params: {
  configurationFingerprint?: string
  invitationTokenHash: string
  oauthConfigVersion: number
  userId: string
  credentialGroupId: string
  email: string
  enrollmentId: string
  workspaceId?: string
  organizationId?: string
  mcpServerId: string
  mcpServerName: string
  tokens: OAuthTokens
  tools: ManagedMcpToolSnapshot[]
  identity?: ManagedMcpAccountIdentity | null
  connectionIntent?: CredentialGroupConnectionIntent
}): Promise<{
  connectionId: string
  created: boolean
  displayName: string
  enrollmentStatus: 'in_progress' | 'completed'
}> {
  const scope = resourceScopeFromOwner(params)
  const encryptedOauthTokenSet = await encryptManagedMcpTokens(
    params.tokens,
    params.configurationFingerprint
  )
  const now = new Date()
  const accessTokenExpiresAt =
    typeof params.tokens.expires_in === 'number'
      ? new Date(now.getTime() + params.tokens.expires_in * 1000)
      : null
  return db.transaction(async (tx) => {
    await lockCredentialGroupEnrollmentLifecycle(tx, params.enrollmentId)
    const [source] = await tx
      .select({
        enrollmentStatus: credentialGroupEnrollment.status,
        credentialGroupId: credentialGroupEnrollment.credentialGroupId,
        groupStatus: credentialGroup.status,
        linkedCredentialGroupId: mcpServers.credentialGroupId,
        managedConnectorId: mcpServers.managedConnectorId,
      })
      .from(credentialGroupEnrollment)
      .innerJoin(
        credentialGroup,
        eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId)
      )
      .innerJoin(mcpServers, eq(mcpServers.id, params.mcpServerId))
      .where(
        and(
          eq(credentialGroupEnrollment.id, params.enrollmentId),
          eq(credentialGroupEnrollment.credentialGroupId, params.credentialGroupId),
          eq(credentialGroupEnrollment.email, params.email),
          eq(credentialGroupEnrollment.userId, params.userId),
          liveEnrollmentLinkCondition(params.invitationTokenHash),
          resourceScopeCondition(credentialGroup, scope),
          resourceScopeCondition(mcpServers, scope),
          eq(mcpServers.oauthConfigVersion, params.oauthConfigVersion),
          eq(mcpServers.authType, 'oauth'),
          eq(mcpServers.enabled, true),
          isNull(mcpServers.deletedAt)
        )
      )
      .limit(1)
      .for('update')
    if (
      !source ||
      !source.managedConnectorId ||
      source.groupStatus !== 'active' ||
      source.linkedCredentialGroupId !== source.credentialGroupId
    ) {
      throw new ManagedMcpCredentialError('Managed MCP connection is no longer available', 404)
    }
    const connectorId = managedMcpServerConnectorId(source.managedConnectorId)
    if (
      connectorId === CUSTOM_MCP_CONNECTOR_ID &&
      !(await connectableCustomMcpServerIds(params.userId, [params.mcpServerId], tx)).has(
        params.mcpServerId
      )
    )
      throw new ManagedMcpCredentialError('This source is no longer available', 404)
    if (source.managedConnectorId === 'zoom' && !(await isSearchProviderEnabled('zoom', scope)))
      throw new ManagedMcpCredentialError('Zoom Search is not available for this organization', 403)

    const accounts = await tx
      .select({
        id: credential.id,
        displayName: credential.displayName,
        revokedAt: credential.revokedAt,
        managedOauthStatus: credential.managedOauthStatus,
        providerSubjectId: credential.providerSubjectId,
        providerTenantId: credential.providerTenantId,
      })
      .from(credential)
      .where(
        and(
          eq(credential.type, 'managed_mcp'),
          eq(credential.credentialGroupEnrollmentId, params.enrollmentId),
          eq(credential.mcpServerId, params.mcpServerId)
        )
      )
      .for('update')
    const identity = params.identity ?? null
    const existing = resolveAccountWrite({
      intent: params.connectionIntent,
      limit: managedMcpAccountLimit(source.managedConnectorId),
      accounts,
      identity,
    })
    const displayName = identity?.label ?? existing?.displayName ?? params.mcpServerName
    const values = {
      mcpOauthConfigVersion: params.oauthConfigVersion,
      displayName,
      ...(identity
        ? { providerSubjectId: identity.subject, providerTenantId: identity.tenant }
        : {}),
      managedOauthStatus: 'active' as const,
      encryptedOauthTokenSet,
      accessTokenExpiresAt,
      mcpTools: params.tools,
      mcpToolsRefreshedAt: now,
      grantedAt: now,
      revokedAt: null,
      updatedAt: now,
    }
    let connectionId: string
    if (existing) {
      const [updated] = await tx
        .update(credential)
        .set(values)
        .where(and(eq(credential.id, existing.id), eq(credential.type, 'managed_mcp')))
        .returning({ id: credential.id })
      if (!updated) throw new Error('Managed MCP credential update returned no row')
      connectionId = updated.id
    } else {
      const id = generateManagedMcpConnectionId()
      const insert: typeof credential.$inferInsert = {
        id,
        ...resourceScopeColumns(scope),
        type: 'managed_mcp',
        createdBy: null,
        credentialGroupEnrollmentId: params.enrollmentId,
        mcpServerId: params.mcpServerId,
        ...values,
        createdAt: now,
      }
      const [created] = await tx.insert(credential).values(insert).returning({ id: credential.id })
      if (!created) throw new Error('Managed MCP credential insert returned no row')
      connectionId = created.id
    }

    const [updatedEnrollment] = await tx
      .update(credentialGroupEnrollment)
      .set({
        status: source.enrollmentStatus === 'completed' ? 'completed' : 'in_progress',
        ...(source.enrollmentStatus === 'completed' ? {} : { completedAt: null }),
        updatedAt: now,
      })
      .where(
        and(
          eq(credentialGroupEnrollment.id, params.enrollmentId),
          eq(credentialGroupEnrollment.credentialGroupId, params.credentialGroupId),
          eq(credentialGroupEnrollment.email, params.email),
          ne(credentialGroupEnrollment.status, 'revoked')
        )
      )
      .returning({ id: credentialGroupEnrollment.id })
    if (!updatedEnrollment) {
      throw new ManagedMcpCredentialError('Managed MCP enrollment is no longer available', 404)
    }
    return {
      connectionId,
      created: !existing,
      displayName,
      enrollmentStatus: source.enrollmentStatus === 'completed' ? 'completed' : 'in_progress',
    }
  })
}

/** Names a connection made before accounts were identified, unless it was identified meanwhile. */
export async function recordManagedMcpAccountIdentity(
  credentialId: string,
  identity: ManagedMcpAccountIdentity
) {
  await db
    .update(credential)
    .set({
      providerSubjectId: identity.subject,
      providerTenantId: identity.tenant,
      displayName: identity.label,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(credential.id, credentialId),
        eq(credential.type, 'managed_mcp'),
        isNull(credential.providerSubjectId)
      )
    )
}

export async function saveManagedMcpRuntimeTokens(
  credentialId: string,
  tokens: OAuthTokens | null,
  expectedTokenVersion: string
): Promise<string | null> {
  const now = new Date()
  const envelope = tokens ? await decryptManagedMcpEnvelope(expectedTokenVersion) : undefined
  const encryptedOauthTokenSet = tokens
    ? await encryptManagedMcpTokens(tokens, envelope?.configurationFingerprint)
    : null
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select({ enrollmentId: credential.credentialGroupEnrollmentId })
      .from(credential)
      .where(and(eq(credential.id, credentialId), eq(credential.type, 'managed_mcp')))
      .limit(1)
    if (!source?.enrollmentId) {
      throw new ManagedMcpCredentialError('Managed MCP credential is no longer active', 401)
    }
    await lockCredentialGroupEnrollmentLifecycle(tx, source.enrollmentId)
    const updated = await tx
      .update(credential)
      .set(
        tokens
          ? {
              encryptedOauthTokenSet,
              managedOauthStatus: 'active',
              accessTokenExpiresAt:
                typeof tokens.expires_in === 'number'
                  ? new Date(now.getTime() + tokens.expires_in * 1000)
                  : null,
              updatedAt: now,
            }
          : {
              encryptedOauthTokenSet: null,
              managedOauthStatus: 'needs_reauth',
              accessTokenExpiresAt: null,
              updatedAt: now,
            }
      )
      .where(
        and(
          eq(credential.id, credentialId),
          eq(credential.type, 'managed_mcp'),
          eq(credential.managedOauthStatus, 'active'),
          eq(credential.encryptedOauthTokenSet, expectedTokenVersion)
        )
      )
      .returning({ id: credential.id })
    if (updated.length !== 1) {
      throw new ManagedMcpCredentialError('Managed MCP credential grant changed', 401)
    }
    if (!tokens) {
      await enqueueConnectionReconnectNotices(tx, { kind: 'managed', ids: [credentialId] })
    }
    return encryptedOauthTokenSet
  })
}

/** Replaces the editor snapshot only after a complete live tools/list succeeds. */
export async function saveManagedMcpToolSnapshot(
  credentialId: string,
  tools: ManagedMcpToolSnapshot[],
  expectedConfigVersion: number,
  expectedGrantedAt: Date
): Promise<void> {
  const updated = await db
    .update(credential)
    .set({ mcpTools: tools, mcpToolsRefreshedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(credential.id, credentialId),
        eq(credential.type, 'managed_mcp'),
        eq(credential.managedOauthStatus, 'active'),
        eq(credential.mcpOauthConfigVersion, expectedConfigVersion),
        eq(credential.grantedAt, expectedGrantedAt)
      )
    )
    .returning({ id: credential.id })
  if (updated.length !== 1) {
    throw new ManagedMcpCredentialError('Managed MCP credential grant changed', 401)
  }
}
