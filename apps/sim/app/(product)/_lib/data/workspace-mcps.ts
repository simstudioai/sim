'use client'

import {
  findHostedMcpServer,
  HOSTED_MCP_SERVERS,
  hostedMcpServerAt,
} from '@/lib/mcp/hosted-servers'
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useMcpServers } from '@/hooks/queries/mcp'

/** One row of the MCPs tab: a server the workspace added, or a hosted server it has yet to add. */
export interface WorkspaceMcpRow {
  /** A server's id, or a hosted server's app id; either opens its page in place. */
  id: string
  name: string
  description: string
  /** The app whose mark the row carries, when its server is one the catalog knows. */
  providerId?: string
}

/** A hosted server's page before the workspace adds it: what it does, where it lives, how it signs in. */
export interface HostedMcpServerView {
  appId: string
  name: string
  description: string
  /** Absent where each account serves its own address, which the person enters when they connect. */
  url?: string
  signIn: string
}

/**
 * The hosted server an app id names, for its page on the MCPs tab. Its Connect opens the Connect MCP
 * dialog with the name and address filled in, so the workspace adds it through the same create and
 * sign-in flow as any server; a server that signs in only with a vendor-issued client asks for that
 * client there. A one-click connect with Sim's own OAuth clients, as Sim Search's managed connectors
 * sign in, replaces that dialog here once the server side exists (SIM-1583).
 */
export function findHostedMcpServerView(appId: string): HostedMcpServerView | undefined {
  const server = findHostedMcpServer(appId)
  if (!server) return undefined
  return {
    appId: server.appId,
    name: server.name,
    description: server.description,
    url: server.url,
    signIn:
      server.registration === 'dynamic'
        ? `Sign in with ${server.name}`
        : `Sign in with an OAuth app you register with ${server.name}`,
  }
}

/** The app whose mark a workspace's server carries, when its address is a hosted server's. */
export function hostedMcpAppIdAt(url: string | null | undefined): string | undefined {
  return hostedMcpServerAt(url)?.appId
}

/**
 * One workspace's MCP servers for the Integrations MCPs tab, laid out as the Apps tab is: Connected
 * holds the servers the workspace added, each with its app's mark when its address is a hosted
 * server's, and Available holds the hosted servers it has not (`lib/mcp/hosted-servers.ts`). A server
 * Search manages for a connected account or a managed connector is not one the workspace added, so
 * the tab leaves it out, as the MCP tool picker does. With `enabled` false the servers are left unread.
 * Connecting a server, which Connect does in place (docs/platform-brief.md L483), needs write access
 * to the workspace.
 */
export function useWorkspaceMcpServers(workspaceId: string | undefined, enabled = true) {
  const query = useMcpServers(enabled ? (workspaceId ?? '') : '')
  const { canEdit } = useWorkspaceRole(workspaceId)
  const own = workspaceId
    ? query.data?.filter((server) => !server.credentialGroupId && !server.managedConnectorId)
    : undefined
  const connected = own?.map((server): WorkspaceMcpRow => {
    const hosted = hostedMcpServerAt(server.url)
    return {
      id: server.id,
      name: server.name || hosted?.name || 'Unnamed server',
      description: server.description || hosted?.description || server.url || '',
      providerId: hosted?.appId,
    }
  })
  const added = new Set(connected?.flatMap((row) => (row.providerId ? [row.providerId] : [])))
  const available = connected && HOSTED_MCP_SERVERS.filter((server) => !added.has(server.appId))
  return {
    query,
    connected,
    available: available?.map(
      (server): WorkspaceMcpRow => ({
        id: server.appId,
        name: server.name,
        description: server.description,
        providerId: server.appId,
      })
    ),
    canConnect: Boolean(workspaceId && canEdit),
  }
}
