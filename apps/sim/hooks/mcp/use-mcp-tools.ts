/**
 * Hook for discovering and managing MCP tools
 *
 * This hook provides a unified interface for accessing MCP tools
 * using TanStack Query for optimal caching and performance
 */

import type { ComponentType, SVGProps } from 'react'
import { useCallback, useMemo } from 'react'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import { McpIcon } from '@/components/icons'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import { getManagedMcpConnectorBgColor } from '@/lib/credential-groups/managed-mcp-connectors'
import { createMcpToolId } from '@/lib/mcp/shared'
import type { McpToolSchema } from '@/lib/mcp/types'
import { useMcpToolsQuery } from '@/hooks/queries/mcp'
import { mcpKeys } from '@/hooks/queries/utils/mcp-keys'

const logger = createLogger('useMcpTools')

interface McpToolForUI {
  id: string
  name: string
  description?: string
  serverId: string
  canonicalServerId?: string
  serverName: string
  type: 'mcp'
  inputSchema: McpToolSchema
  outputSchema?: McpToolSchema
  bgColor: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

export interface UseMcpToolsResult {
  mcpTools: McpToolForUI[]
  isLoading: boolean
  error: string | null
  refreshTools: () => Promise<void>
  getToolsByServer: (serverId: string) => McpToolForUI[]
}

export function useMcpTools(workspaceId: string): UseMcpToolsResult {
  const queryClient = useQueryClient()

  const { data: mcpToolsData, isLoading, error: queryError } = useMcpToolsQuery(workspaceId)

  const mcpTools = useMemo<McpToolForUI[]>(() => {
    return mcpToolsData.map((tool) => ({
      id: createMcpToolId(tool.serverId, tool.name),
      name: tool.name,
      description: tool.description,
      serverId: tool.serverId,
      canonicalServerId: tool.canonicalServerId,
      serverName: tool.serverName,
      type: 'mcp' as const,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      bgColor: getManagedMcpConnectorBgColor(tool.managedConnectorId) ?? '#6366F1',
      icon: tool.managedConnectorId ? getManagedMcpConnectorIcon(tool.managedConnectorId) : McpIcon,
    }))
  }, [mcpToolsData])

  // Soft refresh — invalidate per-server entries. For cache-bypass, use `useForceRefreshMcpTools`.
  const refreshTools = useCallback(async () => {
    if (!workspaceId) {
      logger.warn('Cannot refresh tools: no workspaceId provided')
      return
    }

    await queryClient.invalidateQueries({
      queryKey: mcpKeys.serverToolsWorkspace(workspaceId),
    })
  }, [workspaceId, queryClient])

  const getToolsByServer = useCallback(
    (serverId: string): McpToolForUI[] => {
      return mcpTools.filter((tool) => tool.serverId === serverId)
    },
    [mcpTools]
  )

  return {
    mcpTools,
    isLoading,
    error: queryError ? getUserFacingErrorMessage(queryError, "Couldn't load MCP tools") : null,
    refreshTools,
    getToolsByServer,
  }
}
