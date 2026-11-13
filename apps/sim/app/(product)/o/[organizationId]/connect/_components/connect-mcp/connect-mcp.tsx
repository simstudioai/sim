'use client'

import { McpServerFormModal } from '@/app/(product)/_components/mcp-server-form/mcp-server-form'
import {
  useAllowedMcpDomains,
  useAvailableEnvVarKeys,
  useCreateMcpServer,
  useMcpOauthPopup,
} from '@/app/(product)/_lib/data/mcp'

interface ConnectMcpProps {
  workspaceId: string
  onClose: () => void
}

/**
 * Connects an MCP server from Connect itself (docs/platform-brief.md L483), with the same form and
 * create operation workspace Settings uses; an OAuth server opens its sign-in once it is added.
 */
export function ConnectMcp({ workspaceId, onClose }: ConnectMcpProps) {
  const createServer = useCreateMcpServer()
  const availableEnvVars = useAvailableEnvVarKeys(workspaceId, { enabled: true })
  const domains = useAllowedMcpDomains({ enabled: true })
  const { startOauthForServer } = useMcpOauthPopup({ workspaceId })
  const domainPolicyError = domains.isError
    ? 'Unable to load the MCP domain policy. Try again before saving this server.'
    : undefined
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
      availableEnvVars={availableEnvVars}
      allowedMcpDomains={domains.data ?? null}
      domainPolicyUnavailable={domains.isPending || domains.isError}
      domainPolicyError={domainPolicyError}
      canChangeDestination
    />
  )
}
