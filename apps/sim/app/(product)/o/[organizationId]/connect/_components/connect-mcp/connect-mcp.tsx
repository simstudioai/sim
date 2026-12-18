'use client'

import { McpServerFormModal } from '@/app/(product)/_components/mcp-server-form/mcp-server-form'
import { buildAddInitialData } from '@/app/(product)/_components/mcp-server-form/server-status'
import { useCreateMcpServer, useMcpOauthPopup } from '@/app/(product)/_lib/data/mcp'

interface ConnectMcpProps {
  workspaceId: string
  /** A hosted server's name and address, filled in for the person to confirm. */
  preset?: { name: string; url?: string }
  onConnected?: (serverId: string) => void
  onClose: () => void
}

/**
 * Connects an MCP server from Connect itself (docs/platform-brief.md L483), with the same form and
 * create operation the workflow editor uses; an OAuth server opens its sign-in once it is added.
 */
export function ConnectMcp({ workspaceId, preset, onConnected, onClose }: ConnectMcpProps) {
  const createServer = useCreateMcpServer()
  const { startOauthForServer } = useMcpOauthPopup({ workspaceId })
  return (
    <McpServerFormModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      mode='add'
      initialData={preset && buildAddInitialData(preset.name, preset.url)}
      onSubmit={async (config) => {
        const result = await createServer.mutateAsync({
          workspaceId,
          config: { ...config, enabled: true },
        })
        if (result.authType === 'oauth') await startOauthForServer(result.serverId)
        onConnected?.(result.serverId)
      }}
      workspaceId={workspaceId}
    />
  )
}
