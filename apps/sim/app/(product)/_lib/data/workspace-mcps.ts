'use client'

import { workspacePath } from '@/lib/navigation/paths'
import { mcpServerIdParam } from '@/lib/settings/search-params'
import { useWorkspaceUserPermissions } from '@/app/(product)/_lib/data/tables/permissions'
import { useMcpServers } from '@/hooks/queries/mcp'

/**
 * One workspace's custom MCP servers for the Integrations MCPs tab, each opening its page in the
 * workspace's MCP settings, where servers are connected and managed. A server Search manages for a
 * connected account or a managed connector is not one the workspace added, so the tab leaves it out,
 * as the MCP tool picker does. With `enabled` false the servers are left unread. Connecting a server,
 * which Connect does in place (docs/platform-brief.md L483), needs write access to the workspace.
 */
export function useWorkspaceMcpServers(workspaceId: string | undefined, enabled = true) {
  const query = useMcpServers(enabled ? (workspaceId ?? '') : '')
  const { canEdit } = useWorkspaceUserPermissions(workspaceId ?? '')
  return {
    query,
    servers: workspaceId
      ? query.data
          ?.filter((server) => !server.credentialGroupId && !server.managedConnectorId)
          .map((server) => ({
            id: server.id,
            name: server.name,
            description: server.description || server.url || '',
            href: workspacePath(
              workspaceId,
              `settings/mcp?${new URLSearchParams({ [mcpServerIdParam.key]: server.id })}`
            ),
          }))
      : undefined,
    canConnect: Boolean(workspaceId && canEdit),
  }
}
