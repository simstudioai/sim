import { isDeepStrictEqual } from 'node:util'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServerOauth,
  mcpServers,
  member,
  organizationMcpSource,
  organizationMcpTool,
  organizationSearchIntegration,
} from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { and, asc, count, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { encryptSecret } from '@/lib/core/security/encryption'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'
import { enqueueConnectionReconnectNotices } from '@/lib/credentials/reconnect-notice-queue'
import {
  CUSTOM_MCP_DISCONNECT_EVENT,
  type CustomMcpDisconnectPayload,
} from '@/lib/custom-mcp/disconnect-event'
import { customMcpSourceKey } from '@/lib/custom-mcp/tool-policy'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { lockOrganizationSearchApproval } from '@/lib/knowledge/search/integration-policy'
import {
  type CustomSourceHeaderInput,
  findSignInService,
  requireConfirmedSignIn,
  requireServerUrl,
  resolveHeaders,
} from '@/ee/sim-search/lib/custom-sources/connection'

/** Sources one organization can add, which also bounds every list of them. */
const CUSTOM_SOURCE_LIMIT = 50

export interface CustomSourceConnectionInput {
  name: string
  url: string
  /** The service the admin was shown and agreed to. */
  authorizationServer: string
  headers: CustomSourceHeaderInput[]
  oauthClientId: string | null
  /** Omitted keeps the saved secret; null removes it. */
  oauthClientSecret?: string | null
}

const notFound = () => new OrchestrationError('not_found', 'This source was removed')

function sourceRows(organizationId: string, executor: DbOrTx, sourceId?: string) {
  return executor
    .select({
      id: organizationMcpSource.id,
      serverId: mcpServers.id,
      groupId: mcpServers.credentialGroupId,
      name: mcpServers.name,
      url: mcpServers.url,
      headers: mcpServers.headers,
      oauthClientId: mcpServers.oauthClientId,
      oauthClientSecret: mcpServers.oauthClientSecret,
      oauthConfigVersion: mcpServers.oauthConfigVersion,
      iconUrl: organizationMcpSource.iconUrl,
      authorizationServer: organizationMcpSource.authorizationServer,
      setupCompletedAt: organizationMcpSource.setupCompletedAt,
      lastToolRevision: organizationMcpSource.lastToolRevision,
      searchSetup: organizationMcpSource.searchSetup,
      searchSetupRevision: organizationMcpSource.searchSetupRevision,
      searchSetupBrokenReason: organizationMcpSource.searchSetupBrokenReason,
      approved: organizationSearchIntegration.approved,
    })
    .from(organizationMcpSource)
    .innerJoin(mcpServers, eq(mcpServers.id, organizationMcpSource.mcpServerId))
    .leftJoin(
      organizationSearchIntegration,
      and(
        eq(organizationSearchIntegration.organizationId, organizationMcpSource.organizationId),
        eq(
          organizationSearchIntegration.connectorType,
          sql`${customMcpSourceKey('')} || ${organizationMcpSource.id}`
        )
      )
    )
    .where(
      and(
        eq(organizationMcpSource.organizationId, organizationId),
        sourceId ? eq(organizationMcpSource.id, sourceId) : undefined,
        isNull(mcpServers.deletedAt)
      )
    )
    .orderBy(asc(mcpServers.name), asc(organizationMcpSource.id))
    .limit(CUSTOM_SOURCE_LIMIT)
}

type SourceRow = Awaited<ReturnType<typeof sourceRows>>[number]

function customSourceStatus(row: Pick<SourceRow, 'setupCompletedAt' | 'approved'>) {
  if (!row.setupCompletedAt) return 'setup' as const
  return row.approved ? ('on' as const) : ('off' as const)
}

function headerRecord(headers: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(toRecord(headers)).flatMap(([name, value]) =>
      typeof value === 'string' ? [[name, value]] : []
    )
  )
}

export async function loadCustomSource(
  organizationId: string,
  sourceId: string,
  executor: DbOrTx = db
) {
  const [row] = await sourceRows(organizationId, executor, sourceId)
  if (!row) throw notFound()
  return { ...row, headers: headerRecord(row.headers), status: customSourceStatus(row) }
}

/** Refuses someone who stopped being an admin after the request was authorized, until it commits. */
async function requireCurrentAdmin(tx: DbTransaction, organizationId: string, userId: string) {
  const [current] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .for('share')
  if (!isOrgAdminRole(current?.role))
    throw new OrchestrationError('forbidden', 'Organization administrator access is required')
}

/** Takes the locks in the order sign-in and built-in setup do: approval, group, server, source. */
async function lockCustomSource(
  tx: DbTransaction,
  organizationId: string,
  userId: string,
  sourceId: string
) {
  await lockOrganizationSearchApproval(tx, organizationId)
  await requireCurrentAdmin(tx, organizationId, userId)
  const unlocked = await loadCustomSource(organizationId, sourceId, tx)
  if (unlocked.groupId)
    await tx
      .select({ id: credentialGroup.id })
      .from(credentialGroup)
      .where(eq(credentialGroup.id, unlocked.groupId))
      .for('update')
  await tx
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, unlocked.serverId))
    .for('update')
  await tx
    .select({ id: organizationMcpSource.id })
    .from(organizationMcpSource)
    .where(eq(organizationMcpSource.id, sourceId))
    .for('update')
  return loadCustomSource(organizationId, sourceId, tx)
}

/** Runs an admin's change against the source as it is once nobody else can change it. */
export function withLockedCustomSource<T>(
  organizationId: string,
  userId: string,
  sourceId: string,
  change: (tx: DbTransaction, source: Awaited<ReturnType<typeof loadCustomSource>>) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) =>
    change(tx, await lockCustomSource(tx, organizationId, userId, sourceId))
  )
}

async function requireUnusedUrl(
  tx: DbTransaction,
  organizationId: string,
  url: string,
  exceptServerId?: string
) {
  const [other] = await tx
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(
      and(
        eq(mcpServers.organizationId, organizationId),
        eq(mcpServers.url, url),
        isNull(mcpServers.deletedAt),
        exceptServerId ? ne(mcpServers.id, exceptServerId) : undefined
      )
    )
    .limit(1)
  if (other)
    throw new OrchestrationError('conflict', 'Your organization already added this address')
}

/** Checks an address and returns the sign-in service an admin confirms before anything is saved. */
export async function inspectCustomSource(rawUrl: string) {
  const url = await requireServerUrl(rawUrl)
  return { url, ...(await findSignInService(url)) }
}

export async function createCustomSource(
  organizationId: string,
  userId: string,
  input: CustomSourceConnectionInput
) {
  const url = await requireServerUrl(input.url)
  const headers = resolveHeaders(input.headers)
  if (input.oauthClientSecret && !input.oauthClientId)
    throw new OrchestrationError('validation', 'Add the client ID that goes with this secret')
  await requireConfirmedSignIn(url, input.authorizationServer, input.oauthClientId)
  const oauthClientSecret = input.oauthClientSecret
    ? (await encryptSecret(input.oauthClientSecret)).encrypted
    : null
  return db.transaction(async (tx) => {
    await lockOrganizationSearchApproval(tx, organizationId)
    await requireCurrentAdmin(tx, organizationId, userId)
    const group = await ensureWorkspaceAccountsGroup(
      { kind: 'organization', organizationId },
      userId,
      undefined,
      tx
    )
    const [existing] = await tx
      .select({ total: count() })
      .from(organizationMcpSource)
      .innerJoin(mcpServers, eq(mcpServers.id, organizationMcpSource.mcpServerId))
      .where(
        and(eq(organizationMcpSource.organizationId, organizationId), isNull(mcpServers.deletedAt))
      )
    if ((existing?.total ?? 0) >= CUSTOM_SOURCE_LIMIT)
      throw new OrchestrationError(
        'validation',
        `An organization can add ${CUSTOM_SOURCE_LIMIT} custom sources. Remove one first.`
      )
    await requireUnusedUrl(tx, organizationId, url)
    const serverId = generateId()
    const sourceId = generateId()
    await tx.insert(mcpServers).values({
      id: serverId,
      organizationId,
      credentialGroupId: group.id,
      managedConnectorId: CUSTOM_MCP_CONNECTOR_ID,
      createdBy: userId,
      name: input.name,
      transport: 'streamable-http',
      url,
      authType: 'oauth',
      oauthClientId: input.oauthClientId,
      oauthClientSecret,
      headers,
      /** Sim may connect during setup; people are refused until the source is turned on. */
      enabled: true,
    })
    await tx.insert(organizationMcpSource).values({
      id: sourceId,
      mcpServerId: serverId,
      organizationId,
      authorizationServer: input.authorizationServer,
    })
    return { sourceId, serverId, groupId: group.id, name: input.name }
  })
}

/**
 * Saves the parts of the connection given; the rest stay as they are. Anything that changes where
 * people sign in or what is sent ends every saved grant, because each was given to the old setup.
 * Those grants are dropped without asking the service to revoke them, since the client and service
 * that takes are being replaced.
 */
export async function updateCustomSource(
  organizationId: string,
  userId: string,
  sourceId: string,
  change: Partial<CustomSourceConnectionInput> & { configVersion: number }
) {
  const before = await loadCustomSource(organizationId, sourceId)
  const changedMeanwhile = () =>
    new OrchestrationError(
      'conflict',
      'Someone else changed this connection. Load it again to see the change.'
    )
  if (before.oauthConfigVersion !== change.configVersion) throw changedMeanwhile()
  const input = {
    url: change.url ?? before.url ?? '',
    authorizationServer: change.authorizationServer ?? before.authorizationServer ?? '',
    headers: change.headers ?? Object.keys(before.headers).map((name) => ({ name, value: null })),
    oauthClientId: change.oauthClientId === undefined ? before.oauthClientId : change.oauthClientId,
    oauthClientSecret: change.oauthClientSecret,
  }
  const url = await requireServerUrl(input.url)
  const savedHeaders = before.headers
  const sameOrigin = before.url !== null && new URL(before.url).origin === new URL(url).origin
  /** One host can serve many servers, so only a closing slash leaves it the same one. */
  const sameServer = before.url?.replace(/\/$/, '') === url.replace(/\/$/, '')
  /** A saved value was given for the old server, so it is never sent to a new one unasked. */
  const headers = resolveHeaders(input.headers, sameOrigin ? savedHeaders : {})
  const urlChanged = before.url !== url
  const serviceChanged = before.authorizationServer !== input.authorizationServer
  const clientChanged =
    before.oauthClientId !== input.oauthClientId ||
    Boolean(input.oauthClientSecret) ||
    (input.oauthClientSecret === null && before.oauthClientSecret !== null)
  if (input.oauthClientSecret && !input.oauthClientId)
    throw new OrchestrationError('validation', 'Add the client ID that goes with this secret')
  const keepsSecret =
    input.oauthClientSecret === undefined &&
    before.oauthClientSecret !== null &&
    input.oauthClientId !== null
  if (keepsSecret && (serviceChanged || before.oauthClientId !== input.oauthClientId))
    throw new OrchestrationError(
      'validation',
      'Enter the client secret again, because the client or the sign-in service changed'
    )
  if (urlChanged || serviceChanged || clientChanged)
    await requireConfirmedSignIn(url, input.authorizationServer, input.oauthClientId)
  const oauthClientSecret = input.oauthClientSecret
    ? (await encryptSecret(input.oauthClientSecret)).encrypted
    : keepsSecret
      ? before.oauthClientSecret
      : null
  const reconnect =
    urlChanged || serviceChanged || clientChanged || !isDeepStrictEqual(savedHeaders, headers)

  return withLockedCustomSource(organizationId, userId, sourceId, async (tx, source) => {
    if (
      source.oauthConfigVersion !== before.oauthConfigVersion ||
      source.oauthClientSecret !== before.oauthClientSecret
    )
      throw changedMeanwhile()
    if (urlChanged) await requireUnusedUrl(tx, organizationId, url, source.serverId)
    const now = new Date()
    const name = change.name ?? source.name
    await tx
      .update(mcpServers)
      .set({
        name,
        updatedAt: now,
        ...(reconnect
          ? {
              url,
              headers,
              oauthClientId: input.oauthClientId,
              oauthClientSecret,
              oauthConfigVersion: source.oauthConfigVersion + 1,
            }
          : {}),
      })
      .where(eq(mcpServers.id, source.serverId))
    const summary = { serverId: source.serverId, groupId: source.groupId, name }
    if (!reconnect) return { ...summary, reconnect, connectionIds: [] }
    await tx
      .update(organizationMcpSource)
      .set({
        authorizationServer: input.authorizationServer,
        updatedAt: now,
        ...(sameServer
          ? {}
          : {
              searchSetup: null,
              searchSetupRevision: source.searchSetupRevision + 1,
              searchSetupBrokenAt: null,
              searchSetupBrokenReason: null,
            }),
      })
      .where(eq(organizationMcpSource.id, sourceId))
    /** The tools were reviewed on the old server, and another one can give a name a new meaning. */
    if (!sameServer)
      await tx.delete(organizationMcpTool).where(eq(organizationMcpTool.sourceId, sourceId))
    await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, source.serverId))
    const ended = await tx
      .update(credential)
      .set({
        managedOauthStatus: 'needs_reauth',
        encryptedOauthTokenSet: null,
        accessTokenExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(credential.type, 'managed_mcp'),
          eq(credential.mcpServerId, source.serverId),
          eq(credential.managedOauthStatus, 'active')
        )
      )
      .returning({ id: credential.id })
    const connectionIds = ended.map((row) => row.id)
    /** Nobody can reconnect to a source that is off, so nobody is asked to. */
    if (source.status === 'on' && connectionIds.length > 0)
      await enqueueConnectionReconnectNotices(tx, { kind: 'managed', ids: connectionIds })
    return { ...summary, reconnect, connectionIds }
  })
}

export async function setCustomSourceOn(
  tx: DbTransaction,
  organizationId: string,
  sourceId: string,
  approved: boolean
) {
  const now = new Date()
  await tx
    .insert(organizationSearchIntegration)
    .values({ organizationId, connectorType: customMcpSourceKey(sourceId), approved })
    .onConflictDoUpdate({
      target: [
        organizationSearchIntegration.organizationId,
        organizationSearchIntegration.connectorType,
      ],
      set: { approved, updatedAt: now },
    })
  if (approved)
    await tx
      .update(organizationMcpSource)
      .set({ setupCompletedAt: sql`coalesce(${organizationMcpSource.setupCompletedAt}, now())` })
      .where(eq(organizationMcpSource.id, sourceId))
}

/** Every call is refused once this commits. A background job then ends each person's connection. */
export function removeCustomSource(organizationId: string, userId: string, sourceId: string) {
  return withLockedCustomSource(organizationId, userId, sourceId, async (tx, source) => {
    const now = new Date()
    await tx
      .update(mcpServers)
      .set({ enabled: false, deletedAt: now, updatedAt: now })
      .where(eq(mcpServers.id, source.serverId))
    /** Lets the upload cleanup delete the file. */
    await tx
      .update(organizationMcpSource)
      .set({ iconUrl: null, updatedAt: now })
      .where(eq(organizationMcpSource.id, sourceId))
    await tx
      .delete(organizationSearchIntegration)
      .where(
        and(
          eq(organizationSearchIntegration.organizationId, organizationId),
          eq(organizationSearchIntegration.connectorType, customMcpSourceKey(sourceId))
        )
      )
    await enqueueOutboxEvent<CustomMcpDisconnectPayload>(tx, CUSTOM_MCP_DISCONNECT_EVENT, {
      serverId: source.serverId,
    })
    return { serverId: source.serverId, groupId: source.groupId, name: source.name }
  })
}

/** Each source with the viewer's own connection, if they have one that is not disconnected. */
export async function listCustomSources(organizationId: string, userId: string) {
  const [sources, accounts] = await Promise.all([
    sourceRows(organizationId, db),
    db
      .select({
        credentialId: credential.id,
        serverId: credential.mcpServerId,
        displayName: credential.displayName,
        status: credential.managedOauthStatus,
      })
      .from(credential)
      .innerJoin(
        credentialGroupEnrollment,
        eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
      )
      .innerJoin(mcpServers, eq(mcpServers.id, credential.mcpServerId))
      .where(
        and(
          eq(credential.organizationId, organizationId),
          eq(credentialGroupEnrollment.userId, userId),
          eq(mcpServers.managedConnectorId, CUSTOM_MCP_CONNECTOR_ID),
          isNull(mcpServers.deletedAt),
          isNull(credential.revokedAt),
          or(
            eq(credential.managedOauthStatus, 'active'),
            eq(credential.managedOauthStatus, 'needs_reauth')
          )
        )
      )
      .limit(CUSTOM_SOURCE_LIMIT),
  ])
  const accountByServer = new Map(accounts.map((account) => [account.serverId, account]))
  return sources.map((source) => {
    const account = accountByServer.get(source.serverId)
    return {
      sourceId: source.id,
      serverId: source.serverId,
      name: source.name,
      iconUrl: source.iconUrl,
      status: customSourceStatus(source),
      account: account
        ? {
            credentialId: account.credentialId,
            displayName: account.displayName,
            status: account.status === 'active' ? ('active' as const) : ('needs_reauth' as const),
          }
        : null,
    }
  })
}

/** The admin's own connection, which checking a source's tools and trying its Search run on. */
export async function requireOwnAccount(organizationId: string, userId: string, sourceId: string) {
  const account = (await listCustomSources(organizationId, userId)).find(
    (source) => source.sourceId === sourceId
  )?.account
  if (account?.status !== 'active')
    throw new OrchestrationError('validation', 'Connect your own account to this source first')
  return account
}
