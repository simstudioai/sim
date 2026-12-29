import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServerOauth,
  mcpServers,
} from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import {
  type ResourceScope,
  resourceScopeColumns,
  resourceScopeFromOwner,
  resourceScopeKey,
} from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { encryptSecret } from '@/lib/core/security/encryption'
import { isSameOrigin } from '@/lib/core/utils/validation'
import {
  GleanClientRegistrationError,
  type GleanOauthClient,
  registerGleanOauthClient,
} from '@/lib/credential-groups/glean-client-registration'
import {
  getManagedMcpConnector,
  hexMcpUrlFromAddress,
  isCatalogManagedMcpConnector,
  type ManagedMcpConnector,
  type ManagedMcpConnectorId,
  requireManagedMcpConnectorUrl,
  type TenantRegisteredManagedMcpConnectorId,
} from '@/lib/credential-groups/managed-mcp-connectors'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { isSearchProviderEnabled } from '@/lib/knowledge/live/provider-rollout'
import {
  McpDnsResolutionError,
  McpDomainNotAllowedError,
  McpSsrfError,
  validateMcpDomain,
  validateMcpServerSsrf,
} from '@/lib/mcp/domain-check'
import { getSharedHubSpotMcpClient, getSharedZoomMcpClient } from '@/lib/mcp/oauth/shared-clients'
import { generateMcpServerId } from '@/lib/mcp/utils'
import { DEFAULT_HEX_HOST } from '@/tools/hex/utils'

export class ManagedMcpConnectorError extends Error {
  constructor(
    message: string,
    readonly code:
      'validation' | 'not_found' | 'conflict' | 'forbidden' | 'bad_gateway' | 'unavailable'
  ) {
    super(message)
    this.name = 'ManagedMcpConnectorError'
  }
}

export interface ManagedMcpConnectorSummary {
  id: string
  name: string
  description: string | null
  authType: string
  enabled: boolean
  managedConnectorId: ManagedMcpConnectorId
}

export type CreateManagedMcpConnectorInput =
  | { connectorId: Exclude<ManagedMcpConnectorId, TenantRegisteredManagedMcpConnectorId | 'hex'> }
  | {
      connectorId: 'hex'
      /** The Hex workspace address; absent means app.hex.tech. */
      host?: string
    }
  | {
      connectorId: 'databricks'
      name: string
      url: string
      oauthClientId: string
      oauthClientSecret?: string
    }
  | {
      connectorId: 'glean'
      url: string
      /** The organization's own client. Without one, Sim registers itself with their Glean. */
      oauthClientId?: string
      oauthClientSecret?: string
    }

export interface UpdateManagedMcpConnectorInput {
  name?: string
  /** Databricks: the MCP URL. Hex: the workspace address or its MCP URL. */
  url?: string
  oauthClientId?: string
  oauthClientSecret?: string | null
}

export interface ManagedMcpConnectorMutationResult {
  mcpServer: ManagedMcpConnectorSummary
  retiredMcpConnectionIds: string[]
  resetMcpServerIds: string[]
}

function toSummary(row: typeof mcpServers.$inferSelect): ManagedMcpConnectorSummary {
  if (!row.managedConnectorId) {
    throw new Error(`Credential Group MCP server ${row.id} has no managed connector ID`)
  }
  const connector = getManagedMcpConnector(row.managedConnectorId)
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    authType: row.authType,
    enabled: row.enabled,
    managedConnectorId: connector.id,
  }
}

/** Loads setup fields without reading the stored OAuth client secret. */
export async function loadOrganizationDatabricksSetup(
  organizationId: string,
  credentialGroupId: string
) {
  const [server] = await db
    .select({
      id: mcpServers.id,
      name: mcpServers.name,
      url: mcpServers.url,
      oauthClientId: mcpServers.oauthClientId,
      hasOauthClientSecret: sql<boolean>`${mcpServers.oauthClientSecret} IS NOT NULL`,
      enabled: mcpServers.enabled,
    })
    .from(mcpServers)
    .where(
      and(
        eq(mcpServers.organizationId, organizationId),
        eq(mcpServers.credentialGroupId, credentialGroupId),
        eq(mcpServers.managedConnectorId, 'databricks'),
        isNull(mcpServers.deletedAt)
      )
    )
    .limit(1)
  if (!server) throw new ManagedMcpConnectorError('Databricks has not been added', 'not_found')
  return server
}

/** The organization's Hex workspace host; app.hex.tech when the stored URL is unreadable. */
export async function loadOrganizationHexHost(
  organizationId: string,
  credentialGroupId: string
): Promise<string> {
  const [server] = await db
    .select({ url: mcpServers.url })
    .from(mcpServers)
    .where(
      and(
        eq(mcpServers.organizationId, organizationId),
        eq(mcpServers.credentialGroupId, credentialGroupId),
        eq(mcpServers.managedConnectorId, 'hex'),
        isNull(mcpServers.deletedAt)
      )
    )
    .limit(1)
  if (!server) throw new ManagedMcpConnectorError('Hex has not been added', 'not_found')
  try {
    return new URL(hexMcpUrlFromAddress(server.url ?? '')).hostname
  } catch {
    // An unreadable stored endpoint shows the default, so Configure can still repair it.
    return DEFAULT_HEX_HOST
  }
}

/** `isTyped`: a person typed this address, so a host that does not exist is theirs to correct. */
async function validateServerUrl(url: string, isTyped = false): Promise<void> {
  try {
    validateMcpDomain(url)
    await validateMcpServerSsrf(url)
  } catch (error) {
    if (error instanceof McpDomainNotAllowedError || error instanceof McpSsrfError) {
      throw new ManagedMcpConnectorError(error.message, 'forbidden')
    }
    if (error instanceof McpDnsResolutionError) {
      throw new ManagedMcpConnectorError(
        error.message,
        isTyped && error.hostNotFound ? 'validation' : 'bad_gateway'
      )
    }
    throw error
  }
}

/** A connector input whose URL passed the MCP domain and SSRF checks. */
export interface ValidatedManagedMcpConnectorInput {
  input: CreateManagedMcpConnectorInput
  url: string
}

/**
 * Resolves and checks a connector's URL. The SSRF check resolves DNS, so a caller that joins its
 * own transaction runs this before opening it rather than while holding that transaction's locks.
 */
export async function validateManagedMcpConnectorInput(
  input: CreateManagedMcpConnectorInput
): Promise<ValidatedManagedMcpConnectorInput> {
  if (input.connectorId === 'hubspot' && !getSharedHubSpotMcpClient())
    throw new ManagedMcpConnectorError(
      'HubSpot sign-in is not configured. Ask your Sim administrator to configure the HubSpot MCP OAuth client.',
      'validation'
    )
  if (input.connectorId === 'zoom' && !getSharedZoomMcpClient())
    throw new ManagedMcpConnectorError(
      'Zoom sign-in is not configured. Ask your Sim administrator to configure the Zoom MCP OAuth client.',
      'validation'
    )
  const address = 'url' in input ? input.url : 'host' in input ? input.host : undefined
  const url = resolveManagedMcpConnectorUrl(input.connectorId, address)
  await validateServerUrl(url, 'url' in input)
  return { input, url }
}

/** `rawUrl` is the Databricks MCP URL or the typed Hex workspace address. */
function resolveManagedMcpConnectorUrl(
  connectorId: ManagedMcpConnectorId,
  rawUrl?: string
): string {
  try {
    if (connectorId === 'hex' && rawUrl !== undefined) return hexMcpUrlFromAddress(rawUrl)
    return requireManagedMcpConnectorUrl(connectorId, rawUrl)
  } catch (error) {
    if (error instanceof Error) {
      throw new ManagedMcpConnectorError(error.message, 'validation')
    }
    throw error
  }
}

async function retireManagedMcpCredentials(
  credentialGroupId: string,
  mcpServerIds: string[],
  executor: DbOrTx
): Promise<string[]> {
  if (mcpServerIds.length === 0) return []
  const enrollmentIds = executor
    .select({ id: credentialGroupEnrollment.id })
    .from(credentialGroupEnrollment)
    .where(eq(credentialGroupEnrollment.credentialGroupId, credentialGroupId))
  const retired = await executor
    .update(credential)
    .set({
      managedOauthStatus: 'revoked',
      encryptedOauthTokenSet: null,
      accessTokenExpiresAt: null,
      mcpTools: null,
      mcpToolsRefreshedAt: null,
      revokedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(credential.type, 'managed_mcp'),
        inArray(credential.credentialGroupEnrollmentId, enrollmentIds),
        inArray(credential.mcpServerId, mcpServerIds)
      )
    )
    .returning({ id: credential.id })
  return retired.map((row) => row.id)
}

const OWN_GLEAN_CLIENT_ADVICE =
  'Ask your Glean admin to create an OAuth client for Sim, then add it under Use your own OAuth client.'

const GLEAN_REGISTRATION_ERRORS = {
  not_found: {
    code: 'validation',
    message: "Glean wasn't found at this address. Check the MCP URL.",
  },
  refused: {
    code: 'validation',
    message: `Glean didn't let Sim connect by itself. ${OWN_GLEAN_CLIENT_ADVICE}`,
  },
  missing_scopes: {
    code: 'validation',
    message: `Glean gave Sim less access than the import needs. ${OWN_GLEAN_CLIENT_ADVICE}`,
  },
  unavailable: {
    code: 'unavailable',
    message: "Glean didn't respond. Check the MCP URL and try again.",
  },
} as const

async function registerWithGlean(url: string): Promise<GleanOauthClient> {
  try {
    return await registerGleanOauthClient(url)
  } catch (error) {
    if (!(error instanceof GleanClientRegistrationError)) throw error
    const { code, message } = GLEAN_REGISTRATION_ERRORS[error.problem]
    throw new ManagedMcpConnectorError(message, code)
  }
}

/** Refuses a second live connector of one kind in a Credential Group. */
async function requireConnectorNotConfigured(
  scope: ResourceScope,
  credentialGroupId: string,
  connector: ManagedMcpConnector,
  executor: DbOrTx
): Promise<void> {
  const [existing] = await executor
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(
      and(
        resourceScopeCondition(mcpServers, scope),
        eq(mcpServers.credentialGroupId, credentialGroupId),
        eq(mcpServers.managedConnectorId, connector.id),
        isNull(mcpServers.deletedAt)
      )
    )
    .limit(1)
  if (existing) {
    throw new ManagedMcpConnectorError(
      `${connector.name} is already configured for this Credential Group`,
      'conflict'
    )
  }
}

interface ManagedMcpConnectorTarget {
  workspaceId?: string
  organizationId?: string
  credentialGroupId: string
  userId: string
}

export function createManagedMcpConnector(
  params: ManagedMcpConnectorTarget & { input: CreateManagedMcpConnectorInput }
): Promise<ManagedMcpConnectorMutationResult>
/** Joins the caller's transaction with an input validated before that transaction opened. */
export function createManagedMcpConnector(
  params: ManagedMcpConnectorTarget & { validated: ValidatedManagedMcpConnectorInput },
  executor: DbTransaction
): Promise<ManagedMcpConnectorMutationResult>
export async function createManagedMcpConnector(
  params: ManagedMcpConnectorTarget &
    ({ input: CreateManagedMcpConnectorInput } | { validated: ValidatedManagedMcpConnectorInput }),
  executor?: DbTransaction
): Promise<ManagedMcpConnectorMutationResult> {
  const scope = resourceScopeFromOwner(params)
  const requested = 'validated' in params ? params.validated.input : params.input
  if (requested.connectorId === 'zoom' && !(await isSearchProviderEnabled('zoom', scope)))
    throw new ManagedMcpConnectorError(
      'Zoom Search is not available for this organization',
      'forbidden'
    )
  if (!isCatalogManagedMcpConnector(requested.connectorId) && scope.kind !== 'organization')
    throw new ManagedMcpConnectorError(
      `${getManagedMcpConnector(requested.connectorId).name} can only be registered for an organization`,
      'validation'
    )
  const { input, url } =
    'validated' in params ? params.validated : await validateManagedMcpConnectorInput(params.input)
  const connector = getManagedMcpConnector(input.connectorId)
  const serverId = generateMcpServerId(
    scope.kind === 'workspace' ? scope.workspaceId : resourceScopeKey(scope),
    url
  )
  const name = input.connectorId === 'databricks' ? input.name.trim() : connector.name
  if (!name)
    throw new ManagedMcpConnectorError('Managed MCP connector name is required', 'validation')
  let oauthClientId: string | null = null
  let oauthClientSecret: string | undefined
  if ('url' in input) {
    oauthClientId = input.oauthClientId?.trim() || null
    oauthClientSecret = input.oauthClientSecret
    if (input.connectorId === 'glean' && !oauthClientId && !oauthClientSecret) {
      /** Checked here too, so setting up twice does not leave a second client in Glean. */
      await requireConnectorNotConfigured(scope, params.credentialGroupId, connector, db)
      const registered = await registerWithGlean(url)
      oauthClientId = registered.clientId
      oauthClientSecret = registered.clientSecret
    }
    if (!oauthClientId) {
      throw new ManagedMcpConnectorError(
        `${connector.name} OAuth Client ID is required`,
        'validation'
      )
    }
    if (input.connectorId === 'glean' && !oauthClientSecret) {
      throw new ManagedMcpConnectorError('Glean OAuth Client Secret is required', 'validation')
    }
  }
  const encryptedClientSecret = oauthClientSecret
    ? (await encryptSecret(oauthClientSecret)).encrypted
    : null

  try {
    const create = async (tx: DbOrTx) => {
      const [group] = await tx
        .select({ id: credentialGroup.id })
        .from(credentialGroup)
        .where(
          and(
            eq(credentialGroup.id, params.credentialGroupId),
            resourceScopeCondition(credentialGroup, scope)
          )
        )
        .limit(1)
        .for('update')
      if (!group) throw new ManagedMcpConnectorError('Credential group not found', 'not_found')

      await requireConnectorNotConfigured(scope, params.credentialGroupId, connector, tx)

      const [liveServerWithUrl] = await tx
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(
          and(
            resourceScopeCondition(mcpServers, scope),
            eq(mcpServers.url, url),
            isNull(mcpServers.deletedAt)
          )
        )
        .limit(1)
        .for('update')
      if (liveServerWithUrl) {
        throw new ManagedMcpConnectorError(
          'An MCP server with this URL already exists. Remove it from MCP settings first.',
          'conflict'
        )
      }

      const [existingUrl] = await tx
        .select()
        .from(mcpServers)
        .where(and(eq(mcpServers.id, serverId), resourceScopeCondition(mcpServers, scope)))
        .limit(1)
        .for('update')
      const now = new Date()
      if (existingUrl) {
        const [revived] = await tx
          .update(mcpServers)
          .set({
            credentialGroupId: params.credentialGroupId,
            managedConnectorId: connector.id,
            createdBy: params.userId,
            name,
            description: connector.description,
            transport: 'streamable-http',
            url,
            authType: 'oauth',
            oauthClientId,
            oauthClientSecret: encryptedClientSecret,
            oauthConfigVersion: existingUrl.oauthConfigVersion + 1,
            headers: {},
            enabled: true,
            connectionStatus: 'disconnected',
            lastConnected: null,
            lastError: null,
            deletedAt: null,
            updatedAt: now,
          })
          .where(eq(mcpServers.id, serverId))
          .returning()
        if (!revived) throw new Error('Managed MCP server revival returned no row')
        return revived
      }

      const [created] = await tx
        .insert(mcpServers)
        .values({
          id: serverId,
          ...resourceScopeColumns(scope),
          credentialGroupId: params.credentialGroupId,
          managedConnectorId: connector.id,
          createdBy: params.userId,
          name,
          description: connector.description,
          transport: 'streamable-http',
          url,
          authType: 'oauth',
          oauthClientId,
          oauthClientSecret: encryptedClientSecret,
          headers: {},
          enabled: true,
          connectionStatus: 'disconnected',
          lastConnected: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
      if (!created) throw new Error('Managed MCP server insert returned no row')
      return created
    }
    const mcpServer = executor ? await create(executor) : await db.transaction(create)
    return {
      mcpServer: toSummary(mcpServer),
      retiredMcpConnectionIds: [],
      resetMcpServerIds: [],
    }
  } catch (error) {
    if (getPostgresErrorCode(error) === '23505') {
      throw new ManagedMcpConnectorError(
        `${connector.name} is already configured for this Credential Group`,
        'conflict'
      )
    }
    throw error
  }
}

export async function updateManagedMcpConnector(params: {
  workspaceId?: string
  organizationId?: string
  credentialGroupId: string
  connectorId: ManagedMcpConnectorId
  input: UpdateManagedMcpConnectorInput
}): Promise<ManagedMcpConnectorMutationResult> {
  const scope = resourceScopeFromOwner(params)
  const connectorId = params.connectorId
  if (connectorId !== 'databricks' && connectorId !== 'hex') {
    throw new ManagedMcpConnectorError(
      'Only Databricks and Hex connector settings can be changed',
      'validation'
    )
  }
  const current = await db
    .select()
    .from(mcpServers)
    .where(
      and(
        resourceScopeCondition(mcpServers, scope),
        eq(mcpServers.credentialGroupId, params.credentialGroupId),
        eq(mcpServers.managedConnectorId, params.connectorId),
        isNull(mcpServers.deletedAt)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!current) throw new ManagedMcpConnectorError('Managed MCP connector not found', 'not_found')
  const url = resolveManagedMcpConnectorUrl(
    connectorId,
    params.input.url ?? current.url ?? undefined
  )
  if (url !== current.url) await validateServerUrl(url)
  const encryptedSecret =
    params.input.oauthClientSecret === undefined
      ? undefined
      : params.input.oauthClientSecret === null
        ? null
        : (await encryptSecret(params.input.oauthClientSecret)).encrypted

  const result = await db.transaction(async (tx) => {
    const [group] = await tx
      .select({ id: credentialGroup.id })
      .from(credentialGroup)
      .where(
        and(
          eq(credentialGroup.id, params.credentialGroupId),
          resourceScopeCondition(credentialGroup, scope)
        )
      )
      .limit(1)
      .for('update')
    if (!group) throw new ManagedMcpConnectorError('Credential group not found', 'not_found')

    const [locked] = await tx
      .select()
      .from(mcpServers)
      .where(
        and(
          eq(mcpServers.id, current.id),
          resourceScopeCondition(mcpServers, scope),
          eq(mcpServers.credentialGroupId, params.credentialGroupId),
          eq(mcpServers.managedConnectorId, connectorId),
          isNull(mcpServers.deletedAt)
        )
      )
      .limit(1)
      .for('update')
    if (!locked) throw new ManagedMcpConnectorError('Managed MCP connector not found', 'not_found')
    const urlChanged = url !== locked.url
    const targetServerId = generateMcpServerId(
      scope.kind === 'workspace' ? scope.workspaceId : resourceScopeKey(scope),
      url
    )
    if (urlChanged && targetServerId === locked.id) {
      throw new Error(`MCP server ID collision for ${locked.id}`)
    }
    if (urlChanged) {
      const [liveServerWithUrl] = await tx
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(
          and(
            resourceScopeCondition(mcpServers, scope),
            eq(mcpServers.url, url),
            ne(mcpServers.id, locked.id),
            isNull(mcpServers.deletedAt)
          )
        )
        .limit(1)
        .for('update')
      if (liveServerWithUrl) {
        throw new ManagedMcpConnectorError(
          'An MCP server with this URL already exists. Remove it from MCP settings first.',
          'conflict'
        )
      }
    }
    const nextName = params.input.name?.trim() ?? locked.name
    const nextOauthClientId = params.input.oauthClientId?.trim() ?? locked.oauthClientId
    if (!nextName) {
      throw new ManagedMcpConnectorError('Name is required', 'validation')
    }
    if (connectorId === 'databricks' && !nextOauthClientId) {
      throw new ManagedMcpConnectorError('Databricks OAuth Client ID is required', 'validation')
    }
    /**
     * The new host names its own authorization server, so a saved secret never follows the
     * connector there. A path on the same host is the same tenant and keeps it.
     */
    if (
      encryptedSecret === undefined &&
      locked.oauthClientSecret !== null &&
      (!locked.url || !isSameOrigin(locked.url, url))
    ) {
      throw new ManagedMcpConnectorError(
        'Enter the OAuth client secret again to change the server host',
        'validation'
      )
    }
    const nextOauthClientSecret =
      encryptedSecret === undefined ? locked.oauthClientSecret : encryptedSecret
    const changedCredentials =
      urlChanged || nextOauthClientId !== locked.oauthClientId || encryptedSecret !== undefined
    const retiredMcpConnectionIds = changedCredentials
      ? await retireManagedMcpCredentials(params.credentialGroupId, [locked.id], tx)
      : []
    if (changedCredentials) {
      await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, locked.id))
    }
    const now = new Date()
    if (!urlChanged) {
      const [updated] = await tx
        .update(mcpServers)
        .set({
          name: nextName,
          oauthClientId: nextOauthClientId,
          oauthConfigVersion: changedCredentials
            ? locked.oauthConfigVersion + 1
            : locked.oauthConfigVersion,
          ...(encryptedSecret !== undefined ? { oauthClientSecret: encryptedSecret } : {}),
          ...(changedCredentials
            ? { connectionStatus: 'disconnected', lastConnected: null, lastError: null }
            : {}),
          updatedAt: now,
        })
        .where(eq(mcpServers.id, locked.id))
        .returning()
      if (!updated) throw new Error('Managed MCP server update returned no row')
      return {
        mcpServer: toSummary(updated),
        retiredMcpConnectionIds,
        resetMcpServerIds: changedCredentials ? [locked.id] : [],
      }
    }

    const [target] = await tx
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.id, targetServerId), resourceScopeCondition(mcpServers, scope)))
      .limit(1)
      .for('update')
    if (target?.deletedAt === null) {
      throw new ManagedMcpConnectorError(
        'An MCP server with this URL already exists. Remove it from MCP settings first.',
        'conflict'
      )
    }

    await tx
      .update(mcpServers)
      .set({ enabled: false, deletedAt: now, updatedAt: now })
      .where(eq(mcpServers.id, locked.id))
    if (target) {
      await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, target.id))
    }
    const rowValues = {
      credentialGroupId: params.credentialGroupId,
      managedConnectorId: connectorId,
      createdBy: locked.createdBy,
      name: nextName,
      description: getManagedMcpConnector(connectorId).description,
      transport: 'streamable-http',
      url,
      authType: 'oauth',
      oauthClientId: nextOauthClientId,
      oauthClientSecret: nextOauthClientSecret,
      oauthConfigVersion: locked.oauthConfigVersion + 1,
      headers: {},
      enabled: true,
      connectionStatus: 'disconnected',
      lastConnected: null,
      lastError: null,
      deletedAt: null,
      updatedAt: now,
    }
    const [replacement] = target
      ? await tx.update(mcpServers).set(rowValues).where(eq(mcpServers.id, target.id)).returning()
      : await tx
          .insert(mcpServers)
          .values({
            id: targetServerId,
            ...resourceScopeColumns(scope),
            ...rowValues,
            createdAt: now,
          })
          .returning()
    if (!replacement) throw new Error('Managed MCP server replacement returned no row')
    return {
      mcpServer: toSummary(replacement),
      retiredMcpConnectionIds,
      resetMcpServerIds: [locked.id, replacement.id],
    }
  })
  return result
}

export async function deleteManagedMcpConnector(params: {
  workspaceId?: string
  organizationId?: string
  credentialGroupId: string
  connectorId: ManagedMcpConnectorId
}): Promise<{
  mcpServer: ManagedMcpConnectorSummary
  serverIds: string[]
  retiredMcpConnectionIds: string[]
}> {
  const scope = resourceScopeFromOwner(params)
  return db.transaction(async (tx) => {
    const [group] = await tx
      .select({ id: credentialGroup.id })
      .from(credentialGroup)
      .where(
        and(
          eq(credentialGroup.id, params.credentialGroupId),
          resourceScopeCondition(credentialGroup, scope)
        )
      )
      .limit(1)
      .for('update')
    if (!group) throw new ManagedMcpConnectorError('Credential group not found', 'not_found')

    const [server] = await tx
      .select()
      .from(mcpServers)
      .where(
        and(
          resourceScopeCondition(mcpServers, scope),
          eq(mcpServers.credentialGroupId, params.credentialGroupId),
          eq(mcpServers.managedConnectorId, params.connectorId),
          isNull(mcpServers.deletedAt)
        )
      )
      .limit(1)
      .for('update')
    if (!server) throw new ManagedMcpConnectorError('Managed MCP connector not found', 'not_found')
    const retiredMcpConnectionIds = await retireManagedMcpCredentials(
      params.credentialGroupId,
      [server.id],
      tx
    )
    const now = new Date()
    await tx
      .update(mcpServers)
      .set({ enabled: false, deletedAt: now, updatedAt: now })
      .where(eq(mcpServers.id, server.id))
    await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, server.id))
    return {
      mcpServer: toSummary(server),
      serverIds: [server.id],
      retiredMcpConnectionIds,
    }
  })
}
