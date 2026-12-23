'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import { ActivityRow, Badge, Chip, ChipConfirmModal, cn, EmptyLine, Tooltip } from '@sim/emcn'
import { Eye, EyeOff, Plus, RefreshCw } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { McpIcon } from '@/components/icons'
import { ResourceLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { getWorkflowStateContract } from '@/lib/api/contracts/workflows'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import {
  getIssueBadgeLabel,
  getIssueBadgeVariant,
  getMcpToolIssue,
  type McpToolIssue,
} from '@/lib/mcp/tool-validation'
import type { McpTransport } from '@/lib/mcp/types'
import { deleteAction, editAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { mcpServerIdParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { getRefreshActionState } from '@/app/workspace/[workspaceId]/settings/components/mcp/refresh-action-state'
import { getServerToolsLabel } from '@/app/workspace/[workspaceId]/settings/components/mcp/server-tools-label'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useMcpOauthPopup } from '@/hooks/mcp/use-mcp-oauth-popup'
import {
  type McpServer,
  type McpTool,
  useAllowedMcpDomains,
  useCreateMcpServer,
  useDeleteMcpServer,
  useForceRefreshMcpTools,
  useMcpServers,
  useMcpToolsQuery,
  useRefreshMcpServer,
  useStoredMcpTools,
  useUpdateMcpServer,
} from '@/hooks/queries/mcp'
import { useAvailableEnvVarKeys } from '@/hooks/use-available-env-vars'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import type { BlockState } from '@/stores/workflows/workflow/types'
import { McpServerFormModal } from './components'

const logger = createLogger('McpSettings')

function formatTransportLabel(transport: string): string {
  return transport
    .split('-')
    .map((word) =>
      ['http', 'sse', 'stdio'].includes(word.toLowerCase())
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join('-')
}

interface ServerRowProps {
  server: McpServer
  tools: McpTool[]
  isConnecting: boolean
  isLoadingTools?: boolean
  isRefreshing?: boolean
  discoveryError?: string | null
  onViewDetails: () => void
}

/** A server's row in the servers list: opens the server's details. */
function serverRow({
  server,
  tools,
  isConnecting,
  isLoadingTools = false,
  isRefreshing = false,
  discoveryError = null,
  onViewDetails,
}: ServerRowProps) {
  const transportLabel = formatTransportLabel(server.transport || 'http')
  const ServerIcon = server.managedConnectorId
    ? getManagedMcpConnectorIcon(server.managedConnectorId)
    : McpIcon
  const toolsLabel = getServerToolsLabel(
    tools,
    server.connectionStatus,
    server.lastError,
    server.authType
  )
  // Only hard-red when there are no last-known tools to show. A populated, connected server
  // stays on its tool count through a transient probe failure; a persistent failure flips
  // `connectionStatus` to error/disconnected and reads as failed through that path instead.
  const showDiscoveryError =
    Boolean(discoveryError) &&
    tools.length === 0 &&
    server.connectionStatus !== 'error' &&
    server.connectionStatus !== 'disconnected'
  const hasConnectionIssue =
    server.connectionStatus === 'error' ||
    server.connectionStatus === 'disconnected' ||
    showDiscoveryError

  const serverName = server.name || 'Unnamed server'
  // Transport rides on the description rather than beside the name — inside the
  // row's truncating title a long name would clip it away entirely.
  const statusText = server.managedConnectorId
    ? 'Managed by Connections'
    : isConnecting
      ? 'Waiting for authorization…'
      : isRefreshing
        ? 'Refreshing…'
        : isLoadingTools && tools.length === 0
          ? 'Finding tools…'
          : showDiscoveryError
            ? discoveryError
            : toolsLabel

  return (
    <ActivityRow
      key={server.id}
      leading={<ServerIcon />}
      title={serverName}
      detail={
        <>
          {`${transportLabel} · `}
          {/* Only the status reddens — the transport is neutral metadata. */}
          <span
            className={cn(
              hasConnectionIssue && !isConnecting ? 'text-[var(--text-error)]' : undefined
            )}
          >
            {statusText}
          </span>
        </>
      }
      onOpen={onViewDetails}
    />
  )
}

function buildEditInitialData(server: McpServer) {
  const entries: { key: string; value: string }[] = server.headers
    ? Object.entries(server.headers).map(([key, value]) => ({ key, value }))
    : []
  if (entries.length === 0) entries.push({ key: '', value: '' })
  const last = entries[entries.length - 1]
  if (last.key !== '' || last.value !== '') entries.push({ key: '', value: '' })

  return {
    name: server.name || '',
    transport: (server.transport as McpTransport) || 'streamable-http',
    url: server.url || '',
    timeout: 30000,
    headers: entries,
    oauthClientId: server.oauthClientId || undefined,
    hasOauthClientSecret: server.hasOauthClientSecret === true,
  }
}

export function MCP() {
  const params = useParams()
  const workspaceId = params.workspaceId as string
  const workspacePermissions = useUserPermissionsContext()
  const canEdit = canMutateWorkspaceSettingsSection(
    'mcp',
    workspaceRoleCapabilities(workspacePermissions)
  )
  const canEditNow = canMutateWorkspaceSettingsSection('mcp', workspacePermissions)
  const { editPausedReason } = workspacePermissions
  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
  const subview = useSettingsSubview({ idParam: mcpServerIdParam.key })
  const selectedServerId = subview.id
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [showAddModal, setShowAddModal] = useState(false)
  const [editingServerId, setEditingServerId] = useState<string | null>(null)
  const [deletingServers, setDeletingServers] = useState<Set<string>>(() => new Set())
  const [serverToDeleteId, setServerToDeleteId] = useState<string | null>(null)
  const [expandedTools, setExpandedTools] = useState<Set<string>>(() => new Set())
  const isServerFormOpen = showAddModal || editingServerId !== null

  const serversQuery = useMcpServers(workspaceId)
  const {
    isLoading: serversLoading,
    isFetching: serversFetching,
    error: serversError,
    refetch: refetchServers,
  } = serversQuery
  const serversData = readableData(serversQuery)
  const servers = serversData ?? []
  const { data: mcpToolsData = [], toolsStateByServer } = useMcpToolsQuery(workspaceId)
  const storedToolsQuery = useStoredMcpTools(workspaceId, {
    enabled: selectedServerId !== null,
  })
  const refetchStoredTools = storedToolsQuery.refetch
  const storedTools = readableData(storedToolsQuery) ?? []
  const forceRefreshToolsMutation = useForceRefreshMcpTools()
  const forceRefreshTools = forceRefreshToolsMutation.mutate
  const createServerMutation = useCreateMcpServer()
  const deleteServerMutation = useDeleteMcpServer()
  const refreshServerMutation = useRefreshMcpServer()
  const updateServerMutation = useUpdateMcpServer()
  const availableEnvVars = useAvailableEnvVarKeys(workspaceId, { enabled: isServerFormOpen })
  const {
    data: allowedMcpDomains = null,
    isPending: allowedMcpDomainsPending,
    isError: allowedMcpDomainsFailed,
  } = useAllowedMcpDomains({ enabled: isServerFormOpen })
  const domainPolicyUnavailable =
    isServerFormOpen && (allowedMcpDomainsPending || allowedMcpDomainsFailed)
  const domainPolicyError = allowedMcpDomainsFailed
    ? "Couldn't load the MCP domain policy. Try again before saving this server."
    : undefined
  const { connectingServers: connectingOauthServers, startOauthForServer } = useMcpOauthPopup({
    workspaceId,
  })

  const showDeleteDialog = serverToDeleteId !== null

  const initialServerIdRef = useRef(selectedServerId)
  const didDeepLinkRefreshRef = useRef(false)
  useEffect(() => {
    if (didDeepLinkRefreshRef.current) return
    if (!initialServerIdRef.current) return
    didDeepLinkRefreshRef.current = true
    if (canEditNow) forceRefreshTools(workspaceId)
    refetchStoredTools()
  }, [canEditNow, workspaceId, forceRefreshTools, refetchStoredTools])

  const handleRemoveServer = (serverId: string) => {
    setServerToDeleteId(serverId)
  }

  const confirmDeleteServer = async () => {
    if (!serverToDeleteId) return

    const serverId = serverToDeleteId
    setDeletingServers((prev) => new Set(prev).add(serverId))

    try {
      await deleteServerMutation.mutateAsync({ workspaceId, serverId })
      // Deleting from the detail view leaves a dead id in the URL — drop it so Back
      // doesn't land on a server that no longer exists.
      if (selectedServerId === serverId) handleBackToList()
      logger.info('Removed MCP server', { serverId })
    } finally {
      setDeletingServers((prev) => {
        const newSet = new Set(prev)
        newSet.delete(serverId)
        return newSet
      })
    }
  }

  const toolsByServer = (mcpToolsData || []).reduce(
    (acc, tool) => {
      if (!tool?.serverId) return acc
      if (!acc[tool.serverId]) {
        acc[tool.serverId] = []
      }
      acc[tool.serverId].push(tool)
      return acc
    },
    {} as Record<string, typeof mcpToolsData>
  )

  const filteredServers = (servers || []).filter((server) =>
    server.name?.toLowerCase().includes(searchTerm.toLowerCase())
  )

  const handleViewDetails = (serverId: string) => {
    subview.open(serverId)
    if (canEditNow) forceRefreshTools(workspaceId)
    refetchStoredTools()
  }

  const handleBackToList = () => {
    subview.close()
    setExpandedTools(new Set())
  }

  const toggleToolExpanded = (toolName: string) => {
    setExpandedTools((prev) => {
      const newSet = new Set(prev)
      if (newSet.has(toolName)) {
        newSet.delete(toolName)
      } else {
        newSet.add(toolName)
      }
      return newSet
    })
  }

  const handleRefreshServer = async (serverId: string) => {
    try {
      const result = await refreshServerMutation.mutateAsync({ workspaceId, serverId })
      logger.info(
        `Refreshed MCP server: ${serverId}, workflows updated: ${result.workflowsUpdated}`
      )

      const activeWorkflowId = useWorkflowRegistry.getState().activeWorkflowId
      if (activeWorkflowId && result.updatedWorkflowIds?.includes(activeWorkflowId)) {
        logger.info(`Active workflow ${activeWorkflowId} was updated, reloading subblock values`)
        try {
          const { data: workflowData } = await requestJson(getWorkflowStateContract, {
            params: { id: activeWorkflowId },
          })
          if (workflowData?.state?.blocks) {
            useSubBlockStore
              .getState()
              .initializeFromWorkflow(
                activeWorkflowId,
                workflowData.state.blocks as Record<string, BlockState>
              )
          }
        } catch (reloadError) {
          logger.warn('Failed to reload workflow subblock values:', reloadError)
        }
      }
    } catch (error) {
      logger.error('Failed to refresh MCP server:', error)
      toastError("Couldn't refresh MCP server", error)
    }
  }

  useEffect(() => {
    if (!refreshServerMutation.isSuccess && !refreshServerMutation.isError) return
    const timeout = window.setTimeout(() => refreshServerMutation.reset(), 3000)
    return () => window.clearTimeout(timeout)
    // mutation object is unstable; status flags are the triggers
  }, [refreshServerMutation.isSuccess, refreshServerMutation.isError])

  const editingServer = editingServerId
    ? (servers.find((s) => s.id === editingServerId) as McpServer | undefined)
    : undefined
  const editInitialData = editingServer ? buildEditInitialData(editingServer) : undefined

  const selectedServer = (() => {
    if (!selectedServerId) return null
    const server = servers.find((s) => s.id === selectedServerId) as McpServer | undefined
    if (!server) return null
    const serverTools = (toolsByServer[selectedServerId] || []) as McpTool[]
    return { server, tools: serverTools }
  })()

  const getStoredToolIssues = (
    serverId: string,
    toolName: string
  ): { issue: McpToolIssue; workflowName: string }[] => {
    const relevantStoredTools = storedTools.filter(
      (st) => st.serverId === serverId && st.toolName === toolName
    )

    const serverStates = servers.map((s) => ({
      id: s.id,
      url: s.url,
      connectionStatus: s.connectionStatus,
      lastError: s.lastError || undefined,
    }))

    const discoveredTools = mcpToolsData.map((t) => ({
      serverId: t.serverId,
      name: t.name,
      inputSchema: t.inputSchema,
    }))

    const issues: { issue: McpToolIssue; workflowName: string }[] = []

    for (const storedTool of relevantStoredTools) {
      const issue = getMcpToolIssue(
        {
          serverId: storedTool.serverId,
          serverUrl: storedTool.serverUrl,
          toolName: storedTool.toolName,
          schema: storedTool.schema,
        },
        serverStates,
        discoveredTools
      )

      if (issue) {
        issues.push({ issue, workflowName: storedTool.workflowName })
      }
    }

    return issues
  }

  // Only a failure to load the server LIST replaces the list. A tool-discovery failure must
  // not blank the page — the servers still render, each row surfacing its own discovery
  // state via `toolsStateByServer`.
  const listError = serversError
  const showNoResults = searchTerm.trim() && filteredServers.length === 0 && servers.length > 0

  // Delete lives in the detail header only; list rows open the detail.
  const deleteConfirmModal = canEdit ? (
    <ChipConfirmModal
      open={showDeleteDialog}
      onOpenChange={(open) => {
        if (!open) setServerToDeleteId(null)
      }}
      title='Delete MCP server'
      text={[
        {
          text: servers.find((s) => s.id === serverToDeleteId)?.name || 'This server',
          bold: true,
        },
        "'s tools stop working in every workflow that uses them. This cannot be undone",
      ]}
      confirm={{ label: 'Delete', onClick: confirmDeleteServer }}
    />
  ) : null

  if (selectedServerId !== null && serversLoading) return null

  if (selectedServer) {
    const { server, tools } = selectedServer
    const transportLabel = formatTransportLabel(server.transport || 'http')
    const isCurrentRefresh = refreshServerMutation.variables?.serverId === server.id
    const refreshAction = getRefreshActionState({
      mutationStatus: isCurrentRefresh ? refreshServerMutation.status : 'idle',
      connectionStatus: isCurrentRefresh ? refreshServerMutation.data?.status : undefined,
      workflowsUpdated: isCurrentRefresh ? refreshServerMutation.data?.workflowsUpdated : undefined,
    })

    return (
      <SettingsPanel
        back={{ onSelect: handleBackToList }}
        title={server.name || 'Unnamed server'}
        actions={
          canEdit && !server.managedConnectorId
            ? [
                {
                  label: refreshAction.label,
                  icon: RefreshCw,
                  textTone: refreshAction.textTone,
                  onSelect: () => handleRefreshServer(server.id),
                  disabled: refreshAction.disabled || paused.disabled,
                  disabledReason: editPausedReason,
                },
                editAction(() => setEditingServerId(server.id), paused),
                deleteAction(() => handleRemoveServer(server.id), {
                  label: deletingServers.has(server.id) ? 'Deleting…' : 'Delete',
                  disabled: deletingServers.has(server.id) || paused.disabled,
                  disabledReason: editPausedReason,
                }),
              ]
            : []
        }
      >
        {listError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(listError, "Couldn't load MCP servers")}
            isRetrying={serversFetching}
            onRetry={() => void refetchServers()}
          />
        )}
        {storedToolsQuery.error && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(
              storedToolsQuery.error,
              "Couldn't load which workflows use these tools"
            )}
            isRetrying={storedToolsQuery.isFetching}
            onRetry={() => void refetchStoredTools()}
          />
        )}
        <SettingsSection label='Server'>
          <SettingsField label='Transport'>{transportLabel}</SettingsField>

          {server.url && (
            <SettingsField label='URL' breakAll>
              {server.url}
            </SettingsField>
          )}

          {server.managedConnectorId && (
            <SettingsField label='Managed by'>Connections</SettingsField>
          )}

          {server.authType === 'oauth' &&
            server.connectionStatus === 'connected' &&
            !server.managedConnectorId && (
              <SettingsField label='Account'>
                Everyone who uses this server acts as the account that signed in to it
              </SettingsField>
            )}

          {server.connectionStatus !== 'connected' && (
            <SettingsField label='Status'>
              <p className='text-sm text-[var(--text-error)]'>
                {getServerToolsLabel(
                  [],
                  server.connectionStatus,
                  server.lastError,
                  server.authType
                )}
              </p>
            </SettingsField>
          )}

          {canEdit &&
            !server.managedConnectorId &&
            server.authType === 'oauth' &&
            server.connectionStatus !== 'connected' && (
              <SettingsRow label='Authentication'>
                <Chip
                  variant='border-shadow'
                  {...paused}
                  onClick={async () => {
                    await startOauthForServer(server.id)
                  }}
                >
                  {connectingOauthServers.has(server.id) ? 'Reopen authorization' : 'Authorize'}
                </Chip>
              </SettingsRow>
            )}
        </SettingsSection>

        <SettingsList title='Tools' empty='No tools yet'>
          {tools.map((tool) => {
            const issues = getStoredToolIssues(server.id, tool.name)
            const affectedWorkflows = issues.map((i) => i.workflowName)
            const isExpanded = expandedTools.has(tool.name)
            const toolParams: Record<string, unknown> = tool.inputSchema?.properties ?? {}
            const hasParams = Object.keys(toolParams).length > 0
            const requiredParams = tool.inputSchema?.required || []

            return (
              <Fragment key={tool.name}>
                <ActivityRow
                  readOnly
                  title={tool.name}
                  detail={tool.description || undefined}
                  textMetadata={
                    issues.length > 0 ? (
                      <Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          <span className='flex items-center'>
                            <Badge variant={getIssueBadgeVariant(issues[0].issue)}>
                              {getIssueBadgeLabel(issues[0].issue)}
                            </Badge>
                          </span>
                        </Tooltip.Trigger>
                        <Tooltip.Content>Update in: {affectedWorkflows.join(', ')}</Tooltip.Content>
                      </Tooltip.Root>
                    ) : undefined
                  }
                  actions={
                    hasParams ? (
                      <SettingsRowActions
                        subject={tool.name}
                        actions={[
                          {
                            label: isExpanded ? 'Hide parameters' : 'Show parameters',
                            icon: isExpanded ? EyeOff : Eye,
                            primary: true,
                            expanded: isExpanded,
                            onSelect: () => toggleToolExpanded(tool.name),
                          },
                        ]}
                      />
                    ) : undefined
                  }
                />

                {isExpanded && hasParams && (
                  <li className='flex list-none flex-col gap-2 px-2 pb-2'>
                    {Object.entries(toolParams).map(([paramName, param]) => {
                      const paramType =
                        typeof param === 'object' && param !== null
                          ? (param as { type?: string }).type || 'any'
                          : 'any'
                      const paramDesc =
                        typeof param === 'object' && param !== null
                          ? (param as { description?: string }).description
                          : undefined

                      return (
                        <div key={paramName} className='flex flex-col gap-0.5'>
                          <div className='flex items-center gap-2'>
                            <span className='text-sm text-[var(--text-primary)]'>{paramName}</span>
                            <Badge>{paramType}</Badge>
                            {requiredParams.includes(paramName) && <Badge>required</Badge>}
                          </div>
                          {paramDesc && (
                            <p className='text-caption leading-4.5 text-[var(--text-muted)]'>
                              {paramDesc}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </li>
                )}
              </Fragment>
            )
          })}
        </SettingsList>

        {canEdit && (
          <McpServerFormModal
            open={editingServerId !== null}
            onOpenChange={(open) => {
              if (!open) setEditingServerId(null)
            }}
            mode='edit'
            initialData={editInitialData}
            onSubmit={async (config) => {
              await updateServerMutation.mutateAsync({
                workspaceId,
                serverId: server.id,
                updates: {
                  ...config,
                  enabled: server.enabled,
                },
              })
            }}
            workspaceId={workspaceId}
            availableEnvVars={availableEnvVars}
            allowedMcpDomains={allowedMcpDomains}
            domainPolicyUnavailable={domainPolicyUnavailable}
            domainPolicyError={domainPolicyError}
            canChangeDestination={workspacePermissions.canAdmin}
          />
        )}
        {deleteConfirmModal}
      </SettingsPanel>
    )
  }

  return (
    <>
      <SettingsPanel
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search servers…',
        }}
        actions={
          canEdit && !serversLoading && serversData !== undefined
            ? [
                {
                  label: 'Add server',
                  icon: Plus,
                  variant: 'primary',
                  ...paused,
                  onSelect: () => setShowAddModal(true),
                },
              ]
            : []
        }
      >
        {listError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(listError, "Couldn't load MCP servers")}
            isRetrying={serversFetching}
            onRetry={() => void refetchServers()}
          />
        )}
        {!serversData || serversLoading ? null : showNoResults ? (
          <EmptyLine>No matching servers</EmptyLine>
        ) : (
          <SettingsList title='Servers' empty='No MCP servers yet'>
            {filteredServers.map((server) => {
              if (!server?.id) return null
              const tools = toolsByServer[server.id] || []
              const serverToolsState = toolsStateByServer.get(server.id)
              const isLoadingTools = serverToolsState
                ? serverToolsState.isLoading || serverToolsState.isFetching
                : false

              return serverRow({
                server,
                tools,
                isConnecting: connectingOauthServers.has(server.id),
                isLoadingTools,
                isRefreshing:
                  refreshServerMutation.isPending &&
                  refreshServerMutation.variables?.serverId === server.id,
                discoveryError: serverToolsState?.error
                  ? getErrorMessage(serverToolsState.error)
                  : null,
                onViewDetails: () => handleViewDetails(server.id),
              })
            })}
          </SettingsList>
        )}
      </SettingsPanel>

      {canEdit && (
        <McpServerFormModal
          open={showAddModal}
          onOpenChange={setShowAddModal}
          mode='add'
          onSubmit={async (config) => {
            const result = await createServerMutation.mutateAsync({
              workspaceId,
              config: { ...config, enabled: true },
            })
            if (result.authType === 'oauth') {
              await startOauthForServer(result.serverId)
            }
          }}
          workspaceId={workspaceId}
          availableEnvVars={availableEnvVars}
          allowedMcpDomains={allowedMcpDomains}
          domainPolicyUnavailable={domainPolicyUnavailable}
          domainPolicyError={domainPolicyError}
        />
      )}
    </>
  )
}
