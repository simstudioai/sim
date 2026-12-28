import { db } from '@sim/db'
import { credential, mcpServerOauth, mcpServers, organizationMcpSource } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, eq, isNotNull } from 'drizzle-orm'
import { z } from 'zod'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import {
  continueOutboxHandler,
  type DeferredOutboxHandlerResult,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { decryptSecret } from '@/lib/core/security/encryption'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { decryptManagedMcpTokens } from '@/lib/credentials/managed-mcp'
import {
  CUSTOM_MCP_DISCONNECT_EVENT,
  type CustomMcpDisconnectPayload,
} from '@/lib/custom-mcp/disconnect-event'
import { evictMcpServerConnections } from '@/lib/mcp/connection-pool'
import { revokeCustomMcpTokens } from '@/lib/mcp/oauth/revoke'
import { loadOauthRow } from '@/lib/mcp/oauth/storage'

const logger = createLogger('CustomMcpDisconnect')

/** Connections ended per run; each may wait on the sign-in service for several seconds. */
const BATCH_SIZE = 10

type Server = NonNullable<Awaited<ReturnType<typeof loadServer>>>

async function loadServer(serverId: string) {
  const [server] = await db
    .select({
      id: mcpServers.id,
      organizationId: mcpServers.organizationId,
      url: mcpServers.url,
      clientId: mcpServers.oauthClientId,
      clientSecret: mcpServers.oauthClientSecret,
      deletedAt: mcpServers.deletedAt,
      authorizationServer: organizationMcpSource.authorizationServer,
    })
    .from(mcpServers)
    .innerJoin(organizationMcpSource, eq(organizationMcpSource.mcpServerId, mcpServers.id))
    .where(
      and(eq(mcpServers.id, serverId), eq(mcpServers.managedConnectorId, CUSTOM_MCP_CONNECTOR_ID))
    )
    .limit(1)
  return server
}

async function revokeAtProvider(server: Server, encryptedTokens: string) {
  if (!server.url || !server.authorizationServer) return
  try {
    const registered = server.clientId ? null : await loadOauthRow({ mcpServerId: server.id })
    const clientId = server.clientId ?? registered?.clientInformation?.client_id
    if (!clientId) return
    const clientSecret = server.clientSecret
      ? (await decryptSecret(server.clientSecret)).decrypted
      : registered?.clientInformation?.client_secret
    await revokeCustomMcpTokens({
      serverUrl: server.url,
      authorizationServer: server.authorizationServer,
      tokens: await decryptManagedMcpTokens(encryptedTokens),
      clientId,
      clientSecret,
    })
  } catch (error) {
    logger.warn('Could not revoke a custom MCP grant', { error: getErrorMessage(error) })
  }
}

/** One person's disconnect: they may have connected again since, so only a revoked grant is ended. */
async function endRevokedConnection(server: Server, credentialId: string) {
  const [connection] = await db
    .select({ tokens: credential.encryptedOauthTokenSet })
    .from(credential)
    .where(
      and(
        eq(credential.id, credentialId),
        eq(credential.mcpServerId, server.id),
        eq(credential.managedOauthStatus, 'revoked'),
        isNotNull(credential.encryptedOauthTokenSet)
      )
    )
    .limit(1)
  if (!connection?.tokens) return
  await revokeAtProvider(server, connection.tokens)
  await db
    .update(credential)
    .set({ encryptedOauthTokenSet: null, accessTokenExpiresAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(credential.id, credentialId),
        eq(credential.managedOauthStatus, 'revoked'),
        eq(credential.encryptedOauthTokenSet, connection.tokens)
      )
    )
}

/**
 * A removed source: ends and deletes its connections a batch at a time, then drops the client and
 * headers saved for it. Deleted rows are the progress, so a run that stops resumes where it left
 * off. No connection can be added meanwhile, because saving one requires a live server.
 */
async function endRemovedSource(server: Server, signal: AbortSignal) {
  const connections = await db
    .select({ id: credential.id, tokens: credential.encryptedOauthTokenSet })
    .from(credential)
    .where(and(eq(credential.mcpServerId, server.id), eq(credential.type, 'managed_mcp')))
    .orderBy(asc(credential.id))
    .limit(BATCH_SIZE)
  for (const connection of connections) {
    signal.throwIfAborted()
    if (connection.tokens) await revokeAtProvider(server, connection.tokens)
    await db.delete(credential).where(eq(credential.id, connection.id))
    await evictMcpServerConnections(connection.id, 'custom source removed')
  }
  if (connections.length === BATCH_SIZE)
    return continueOutboxHandler('More connections to end for a removed source')
  await db.transaction(async (tx) => {
    await tx
      .update(mcpServers)
      .set({ oauthClientId: null, oauthClientSecret: null, headers: {}, updatedAt: new Date() })
      .where(and(eq(mcpServers.id, server.id), isNotNull(mcpServers.deletedAt)))
    await tx.delete(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, server.id))
  })
}

async function disconnectCustomMcp(
  { serverId, credentialId }: CustomMcpDisconnectPayload,
  { signal }: OutboxEventContext
): Promise<DeferredOutboxHandlerResult | undefined> {
  const server = await loadServer(serverId)
  if (!server) return
  return runWithOutboundOrganization(server.organizationId, async () => {
    if (credentialId) await endRevokedConnection(server, credentialId)
    else if (server.deletedAt) return endRemovedSource(server, signal)
  })
}

const payloadSchema = z.object({
  serverId: z.string().min(1),
  credentialId: z.string().min(1).optional(),
})

export const customMcpOutboxHandlers = {
  [CUSTOM_MCP_DISCONNECT_EVENT]: (rawPayload, context) =>
    disconnectCustomMcp(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
