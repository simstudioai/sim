'use client'

import { McpServerFormModal } from '@/app/(product)/_components/mcp-server-form/mcp-server-form'
import { useCreateMcpServer, useMcpOauthPopup } from '@/app/(product)/_lib/data/mcp'

interface ConnectMcpProps {
  workspaceId: string
  onClose: () => void
}

/**
 * Connects an MCP server from Connect itself (docs/platform-brief.md L483), with the same form and
 * create operation the workflow editor uses; an OAuth server opens its sign-in once it is added.
 */
export function ConnectMcp({ workspaceId, onClose }: ConnectMcpProps) {
  const createServer = useCreateMcpServer()
  const { startOauthForServer } = useMcpOauthPopup({ workspaceId })
  return (
    <McpServerFormModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      mode='add'
      onSubmit={async (config) => {
        const result = await createServer.mutateAsync({
          workspaceId,
          config: { ...config, enabled: true },
        })
        if (result.authType === 'oauth') await startOauthForServer(result.serverId)
      }}
      workspaceId={workspaceId}
    />
  )
}
