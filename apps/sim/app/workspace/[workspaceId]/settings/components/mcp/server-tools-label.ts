import type { McpServer } from '@/lib/api/contracts/mcp'
import { countLabel } from '@/lib/core/utils/count-label'

interface NamedTool {
  name: string
}

export function getServerToolsLabel(
  tools: NamedTool[],
  connectionStatus?: McpServer['connectionStatus'],
  lastError?: McpServer['lastError'],
  authType?: McpServer['authType']
): string {
  if (connectionStatus === 'error') {
    return lastError?.trim() || "Couldn't connect"
  }

  if (connectionStatus === 'disconnected') {
    return (
      lastError?.trim() || (authType === 'oauth' ? 'OAuth authorization required' : 'Not connected')
    )
  }

  const count = tools.length
  const names = count > 0 ? `: ${tools.map((tool) => tool.name).join(', ')}` : ''
  return `${countLabel(count, 'tool')}${names}`
}
