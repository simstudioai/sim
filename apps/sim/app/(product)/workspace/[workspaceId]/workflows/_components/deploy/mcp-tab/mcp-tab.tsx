'use client'

import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { EmptyState } from '@sim/emcn/empty-state'
import { TextAreaField, TextField } from '@sim/emcn/field'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import type { McpToolForm } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/mcp-tab/use-mcp-tool'
import { ParameterDescriptions } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/parameter-descriptions/parameter-descriptions'

interface McpTabProps {
  isDeployed: boolean
  isLoadingDeployedState: boolean
  hasDeployedState: boolean
  tool: McpToolForm
  onCreateServer: () => void
}

/** The MCP tab: the deployed workflow as a tool on the workspace's MCP servers. */
export function McpTab({
  isDeployed,
  isLoadingDeployedState,
  hasDeployedState,
  tool,
  onCreateServer,
}: McpTabProps) {
  if (!isDeployed)
    return (
      <EmptyState
        title='Not deployed'
        description='Deploy your workflow to add it as an MCP tool'
      />
    )
  if (tool.loadError)
    return (
      <FailureNotice
        message={getErrorMessage(tool.loadError, 'Failed to load MCP servers')}
        retrying={tool.retryingLoad}
        onRetry={tool.retryLoad}
      />
    )
  if (tool.isLoading || (isLoadingDeployedState && !hasDeployedState)) return null
  if (tool.servers.length === 0)
    return (
      <EmptyState
        title='No MCP servers'
        description='Create an MCP server to expose your workflows as tools.'
        action={
          <Button variant='outline' size='sm' onClick={onCreateServer}>
            Create MCP server
          </Button>
        }
      />
    )

  const nameReady = Boolean(tool.toolName.trim()) && !tool.toolNameError
  return (
    <>
      <TextField
        label='Tool name'
        placeholder='e.g., book_flight'
        value={tool.toolName}
        onChange={tool.setToolName}
        error={tool.toolNameError ?? undefined}
        hint={
          tool.toolNameError ? undefined : 'Use lowercase letters, numbers, and underscores only'
        }
        autoComplete='off'
      />
      <TextAreaField
        label='Description'
        placeholder={
          tool.descriptionFallback
            ? `Defaults to the workflow description: ${tool.descriptionFallback}`
            : 'Describe what this tool does'
        }
        value={tool.toolDescription}
        onChange={tool.setToolDescription}
      />
      <ParameterDescriptions
        fields={tool.inputFormat}
        value={(name) => tool.parameterDescriptions[name] ?? tool.startDescriptions[name] ?? ''}
        placeholder={(name) => tool.startDescriptions[name] || `Describe ${name}`}
        onChange={tool.setParameterDescription}
        hint='Descriptions default to your Start block inputs; edit to override for this tool.'
      />
      <Combobox
        multiple
        label='Servers'
        options={tool.servers.map((server) => ({ value: server.id, label: server.name }))}
        value={tool.selectedServerIds}
        onValueChange={tool.setSelectedServerIds}
        placeholder='Select servers'
        searchLabel='Search servers'
        disabled={!nameReady || tool.isPending || tool.submitting}
        hint={
          !tool.toolName.trim()
            ? 'Enter a tool name to select servers'
            : tool.toolNameError
              ? 'Fix the tool name to select servers'
              : (tool.saveDisabledReason ?? undefined)
        }
      />
      {tool.saveErrors.length > 0 && (
        <InlineNotice intent='danger' message={tool.saveErrors.join('. ')} />
      )}
    </>
  )
}
