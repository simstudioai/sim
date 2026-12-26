import { db } from '@sim/db'
import { mcpServers, organizationMcpSource } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'
import { loadPreregisteredClient, type PreregisteredClient } from '@/lib/mcp/oauth/provider'

interface ManagedMcpRegistration {
  preregistered?: PreregisteredClient
  /** Set for a custom source: the sign-in service an admin confirmed. */
  authorizationServer?: string
}

/**
 * How people sign in to a managed server. Every sign-in, refresh and revocation reads this, so a
 * custom server that starts naming another sign-in service never receives a client secret there.
 */
export async function loadManagedMcpRegistration(
  serverId: string
): Promise<ManagedMcpRegistration> {
  const [preregistered, [server]] = await Promise.all([
    loadPreregisteredClient(serverId),
    db
      .select({
        connectorId: mcpServers.managedConnectorId,
        authorizationServer: organizationMcpSource.authorizationServer,
      })
      .from(mcpServers)
      .leftJoin(organizationMcpSource, eq(organizationMcpSource.mcpServerId, mcpServers.id))
      .where(eq(mcpServers.id, serverId))
      .limit(1),
  ])
  if (server?.connectorId !== CUSTOM_MCP_CONNECTOR_ID) return { preregistered }
  const { authorizationServer } = server
  if (!authorizationServer) throw new Error('No sign-in service was confirmed for this MCP server')
  return {
    preregistered: preregistered && { ...preregistered, issuer: authorizationServer },
    authorizationServer,
  }
}
