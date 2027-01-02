'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipInput,
  cn,
  SecretInput,
  toast,
  Tooltip,
} from '@sim/emcn'
import { Eye, EyeOff, Plus, RefreshCw } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useParams } from 'next/navigation'
import { McpIcon } from '@/components/icons'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsField } from '@/components/settings/settings-field'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { getWorkflowStateContract } from '@/lib/api/contracts/workflows'
import { countLabel } from '@/lib/core/utils/count-label'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import {
  getIssueBadgeLabel,
  getIssueBadgeVariant,
  getMcpToolIssue,
  type McpToolIssue,
} from '@/lib/mcp/tool-validation'
import type { McpTransport } from '@/lib/mcp/types'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { mcpServerIdParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import {
  isMcpDomainAllowed,
  MCP_CLIENT_ID_HINT,
  McpEnvVarInput,
  type McpHeaderEntry,
  mcpHeaderRows,
  McpHeadersInput,
  mcpHeadersToRecord,
  McpServerFormModal,
} from '@/app/workspace/[workspaceId]/settings/components/mcp/components'
import { getServerToolsLabel } from '@/app/workspace/[workspaceId]/settings/components/mcp/server-tools-label'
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
  useMcpServerTest,
  useMcpToolsQuery,
  useRefreshMcpServer,
  useStoredMcpTools,
  useUpdateMcpServer,
} from '@/hooks/queries/mcp'
import { useAvailableEnvVarKeys } from '@/hooks/use-available-env-vars'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import type { BlockState } from '@/stores/workflows/workflow/types'

const logger = createLogger('McpSettings')

function formatTransportLabel(transport: string): string {
  return transport
    .split('-')
    .map((word) =>
      ['http', 'sse', 'stdio'].includes(word.toLowerCase())
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(' ')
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
function ServerRow({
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
    ? 'Managed by your organization'
    : isConnecting
      ? 'Waiting for sign-in…'
      : isRefreshing
        ? 'Refreshing…'
        : isLoadingTools && tools.length === 0
          ? 'Finding tools…'
          : showDiscoveryError
            ? discoveryError
            : toolsLabel

  return (
    <ActivityRow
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

/** A connection's editable settings. The client secret is write-only: blank keeps the saved one. */
interface McpServerDraft {
  name: string
  url: string
  headers: McpHeaderEntry[]
  oauthClientId: string
  oauthClientSecret: string
}

function draftFromServer(server: McpServer): McpServerDraft {
  return {
    name: server.name || '',
    url: server.url || '',
    headers: mcpHeaderRows(server.headers),
    oauthClientId: server.oauthClientId || '',
    oauthClientSecret: '',
  }
}

function isDraftChanged(draft: McpServerDraft, original: McpServerDraft): boolean {
  return (
    draft.name !== original.name ||
    draft.url !== original.url ||
    draft.oauthClientId !== original.oauthClientId ||
    draft.oauthClientSecret !== '' ||
    JSON.stringify(draft.headers) !== JSON.stringify(original.headers)
  )
}

export function MCP() {
  const params = useParams()
  const workspaceId = params.workspaceId as string
  const workspacePermissions = useUserPermissionsContext()
  const canEdit = canMutateWorkspaceSettingsSection(
    'mcp',
    workspaceRoleCapabilities(workspacePermissions)
  )
  const subview = useSettingsSubview({ idParam: mcpServerIdParam.key })
  const selectedServerId = subview.id
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [showAddModal, setShowAddModal] = useState(false)
  const [serverToDeleteId, setServerToDeleteId] = useState<string | null>(null)
  const [expandedTools, setExpandedTools] = useState<Set<string>>(() => new Set())
  const [draft, setDraft] = useState<McpServerDraft | null>(null)
  const needsServerForm = canEdit && (showAddModal || selectedServerId !== null)

  // The draft belongs to the connection it was typed on. Browser Back changes the sub-view
  // without going through Back, so without this the next connection opened would show, and
  // save, the previous one's edits.
  const [draftOwnerId, setDraftOwnerId] = useState(selectedServerId)
  if (draftOwnerId !== selectedServerId) {
    setDraftOwnerId(selectedServerId)
    if (draft) setDraft(null)
  }

  const serversQuery = useMcpServers(workspaceId)
  const { isLoading: serversLoading, error: serversError } = serversQuery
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
  const { testConnection, isTestingConnection } = useMcpServerTest()
  const availableEnvVars = useAvailableEnvVarKeys(workspaceId, { enabled: needsServerForm })
  const {
    data: allowedMcpDomains = null,
    isPending: allowedMcpDomainsPending,
    isError: allowedMcpDomainsFailed,
  } = useAllowedMcpDomains({ enabled: needsServerForm })
  const domainPolicyUnavailable =
    needsServerForm && (allowedMcpDomainsPending || allowedMcpDomainsFailed)
  const domainPolicyError = allowedMcpDomainsFailed
    ? "Couldn't load MCP domain policy. Try again before saving this server"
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
    if (canEdit) forceRefreshTools(workspaceId)
    refetchStoredTools()
  }, [canEdit, workspaceId, forceRefreshTools, refetchStoredTools])

  const handleRemoveServer = (serverId: string) => {
    setServerToDeleteId(serverId)
  }

  const confirmDeleteServer = async () => {
    if (!serverToDeleteId) return

    const serverId = serverToDeleteId
    await deleteServerMutation.mutateAsync({ workspaceId, serverId })
    // Deleting from the detail view leaves a dead id in the URL — drop it so Back
    // doesn't land on a server that no longer exists.
    if (selectedServerId === serverId) handleBackToList()
    logger.info('Removed MCP server', { serverId })
  }

  const toolsByServer: Record<string, McpTool[]> = {}
  for (const tool of mcpToolsData) {
    if (!tool.serverId) continue
    toolsByServer[tool.serverId] ??= []
    toolsByServer[tool.serverId].push(tool)
  }

  const normalizedSearch = searchTerm.trim().toLowerCase()
  const filteredServers = servers.filter((server) =>
    server.name?.toLowerCase().includes(normalizedSearch)
  )

  const handleViewDetails = (serverId: string) => {
    subview.open(serverId)
    if (canEdit) forceRefreshTools(workspaceId)
    refetchStoredTools()
  }

  const handleBackToList = () => {
    setDraft(null)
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
      logger.info('Refreshed MCP server', { serverId, workflowsUpdated: result.workflowsUpdated })
      if (result.status !== 'connected') {
        toast.error("Couldn't connect to MCP server")
        return
      }
      toast.success(
        result.workflowsUpdated
          ? `Tools refreshed in ${countLabel(result.workflowsUpdated, 'workflow')}`
          : 'Tools refreshed'
      )

      const activeWorkflowId = useWorkflowRegistry.getState().activeWorkflowId
      if (activeWorkflowId && result.updatedWorkflowIds?.includes(activeWorkflowId)) {
        logger.info('Active workflow updated, reloading subblock values', {
          workflowId: activeWorkflowId,
        })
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
      toastError("Couldn't refresh MCP connection", error)
    }
  }

  const selectedServer = (() => {
    if (!selectedServerId) return null
    const server = servers.find((s) => s.id === selectedServerId)
    if (!server) return null
    return { server, tools: toolsByServer[selectedServerId] ?? [] }
  })()

  /** Managed connections are configured by the organization, never here. */
  const editableServer =
    canEdit && !selectedServer?.server.managedConnectorId ? (selectedServer?.server ?? null) : null
  const originalDraft = editableServer ? draftFromServer(editableServer) : null
  const currentDraft = draft ?? originalDraft
  const isDirty = Boolean(draft && originalDraft && isDraftChanged(draft, originalDraft))
  const saving = isTestingConnection || updateServerMutation.isPending

  // Called before every early return — a hook after a gate is skipped on gated renders.
  const guard = useSettingsUnsavedGuard({
    isDirty,
    navigationBlocked: saving || deleteServerMutation.isPending,
    onDiscard: () => setDraft(null),
  })

  const isUrlBlocked =
    !!currentDraft?.url.trim() && !isMcpDomainAllowed(currentDraft.url, allowedMcpDomains)
  const saveDisabledReason = !currentDraft
    ? undefined
    : !currentDraft.name.trim()
      ? 'Name the connection first'
      : !currentDraft.url.trim()
        ? 'Add the server URL first'
        : isUrlBlocked
          ? 'Domain not permitted by server policy'
          : domainPolicyUnavailable
            ? (domainPolicyError ?? "MCP domain policy hasn't loaded")
            : undefined

  /** Saves the way the add form does: the connection must answer (or ask for sign-in) first. */
  const handleSave = async (server: McpServer) => {
    if (!draft || saveDisabledReason) return
    const name = draft.name.trim()
    const transport = (server.transport as McpTransport) || 'streamable-http'
    const headers = mcpHeadersToRecord(draft.headers)
    const oauthClientId = draft.oauthClientId.trim()
    try {
      const connection = await testConnection({
        name,
        transport,
        url: draft.url,
        headers,
        timeout: 30000,
        workspaceId,
      })
      if (!connection.success && !connection.authRequired) {
        toast.error("Couldn't connect to server", { description: connection.error })
        return
      }
      await updateServerMutation.mutateAsync({
        workspaceId,
        serverId: server.id,
        updates: {
          name,
          transport,
          url: draft.url,
          headers,
          timeout: 30000,
          authType: connection.authType,
          oauthClientId:
            oauthClientId !== (server.oauthClientId || '').trim() ? oauthClientId : undefined,
          oauthClientSecret: draft.oauthClientSecret ? draft.oauthClientSecret.trim() : undefined,
          enabled: server.enabled,
        },
      })
      setDraft(null)
    } catch (error) {
      logger.error('Failed to save MCP server:', error)
      toastError("Couldn't save MCP connection", error)
    }
  }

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

  const showNoResults =
    normalizedSearch !== '' && filteredServers.length === 0 && servers.length > 0

  // Delete lives in the detail header only; list rows open the detail.
  const deleteConfirmModal = canEdit ? (
    <ChipConfirmModal
      open={showDeleteDialog}
      onOpenChange={(open) => {
        if (!open) setServerToDeleteId(null)
      }}
      title={`Delete ${servers.find((s) => s.id === serverToDeleteId)?.name || 'MCP connection'}`}
      text='Its tools stop working in every workflow that uses them. This cannot be undone'
      confirm={{ label: 'Delete', onClick: confirmDeleteServer, pendingLabel: 'Deleting…' }}
    />
  ) : null

  if (selectedServerId !== null && serversLoading) return null

  if (selectedServer) {
    const { server, tools } = selectedServer
    const transportLabel = formatTransportLabel(server.transport || 'http')
    const refreshing =
      refreshServerMutation.isPending && refreshServerMutation.variables?.serverId === server.id

    return (
      <SettingsPanel
        back={{ onSelect: () => guard.guardBack(handleBackToList) }}
        title={server.name || 'Unnamed server'}
        actions={
          editableServer
            ? [
                {
                  id: 'refresh-tools',
                  label: refreshing ? 'Refreshing…' : 'Refresh tools',
                  icon: RefreshCw,
                  onSelect: () => handleRefreshServer(server.id),
                  disabled: refreshing,
                },
                ...saveDiscardActions({
                  dirty: isDirty,
                  saving,
                  onSave: () => void handleSave(server),
                  onDiscard: () => setDraft(null),
                  saveDisabled: Boolean(saveDisabledReason),
                  saveDisabledReason,
                }),
                deleteAction(() => handleRemoveServer(server.id)),
              ]
            : []
        }
      >
        {serversError && (
          <QueryLoadError query={serversQuery} fallback="Couldn't load MCP connections" />
        )}
        {storedToolsQuery.error && (
          <QueryLoadError
            query={storedToolsQuery}
            fallback="Couldn't load which workflows use these tools"
          />
        )}
        <SettingsSection label='Server'>
          {currentDraft ? (
            <>
              <SettingsField label='Name' htmlFor='mcp-server-name' required>
                <ChipInput
                  id='mcp-server-name'
                  aria-required
                  value={currentDraft.name}
                  onChange={(e) => setDraft({ ...currentDraft, name: e.target.value })}
                  disabled={saving}
                  autoComplete='off'
                />
              </SettingsField>
              <SettingsField label='Transport'>{transportLabel}</SettingsField>
              <SettingsField
                label='URL'
                htmlFor='mcp-server-url'
                required
                error={isUrlBlocked ? 'Domain not permitted by server policy' : undefined}
                hint={
                  workspacePermissions.hasAdminRole
                    ? undefined
                    : 'Only workspace admins can change the server URL'
                }
              >
                <McpEnvVarInput
                  id='mcp-server-url'
                  aria-required
                  placeholder='https://mcp.server.dev/{{YOUR_API_KEY}}/sse'
                  value={currentDraft.url}
                  onChange={(url) => setDraft({ ...currentDraft, url })}
                  workspaceId={workspaceId}
                  availableEnvVars={availableEnvVars}
                  disabled={saving || !workspacePermissions.hasAdminRole}
                />
              </SettingsField>
              <SettingsField label='Headers'>
                <McpHeadersInput
                  headers={currentDraft.headers}
                  onChange={(headers) => setDraft({ ...currentDraft, headers })}
                  workspaceId={workspaceId}
                  availableEnvVars={availableEnvVars}
                  disabled={saving}
                />
              </SettingsField>
              <SettingsField
                label='Client ID'
                htmlFor='mcp-server-client-id'
                hint={MCP_CLIENT_ID_HINT}
              >
                <ChipInput
                  id='mcp-server-client-id'
                  value={currentDraft.oauthClientId}
                  onChange={(e) => setDraft({ ...currentDraft, oauthClientId: e.target.value })}
                  disabled={saving}
                  name='mcp_oauth_client_id'
                  autoComplete='off'
                  autoCorrect='off'
                  autoCapitalize='off'
                  data-lpignore='true'
                  data-form-type='other'
                />
              </SettingsField>
              <SettingsField label='Client secret' htmlFor='mcp-server-client-secret'>
                <SecretInput
                  id='mcp-server-client-secret'
                  value={currentDraft.oauthClientSecret}
                  onChange={(oauthClientSecret) => setDraft({ ...currentDraft, oauthClientSecret })}
                  disabled={saving}
                  name='mcp_oauth_client_secret'
                  autoComplete='new-password'
                  autoCorrect='off'
                  autoCapitalize='off'
                  data-lpignore='true'
                  data-form-type='other'
                />
              </SettingsField>
            </>
          ) : (
            <>
              <SettingsField label='Transport'>{transportLabel}</SettingsField>
              {server.url && (
                <SettingsField label='URL' breakAll>
                  {server.url}
                </SettingsField>
              )}
            </>
          )}

          {server.managedConnectorId && (
            <SettingsField label='Managed by'>Organization</SettingsField>
          )}

          {server.authType === 'oauth' &&
            server.connectionStatus === 'connected' &&
            !server.managedConnectorId && (
              <SettingsField label='Account'>
                Everyone who uses this server acts as the account that signed in to it
              </SettingsField>
            )}

          {(server.connectionStatus === 'error' || server.connectionStatus === 'disconnected') && (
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
                  onClick={async () => {
                    await startOauthForServer(server.id)
                  }}
                >
                  {connectingOauthServers.has(server.id) ? 'Reopen sign-in' : 'Sign in'}
                </Chip>
              </SettingsRow>
            )}
        </SettingsSection>

        <SettingsList title='Tools' empty='No tools available'>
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
                            id: 'parameters',
                            label: isExpanded ? 'Hide parameters' : 'View parameters',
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
          placeholder: 'Search connections…',
        }}
        actions={
          canEdit
            ? [
                {
                  label: 'Add connection',
                  icon: Plus,
                  variant: 'primary',
                  onSelect: () => setShowAddModal(true),
                },
              ]
            : []
        }
      >
        {serversError && (
          <QueryLoadError query={serversQuery} fallback="Couldn't load MCP connections" />
        )}
        {!serversData || serversLoading ? null : (
          <SettingsList
            empty={showNoResults ? 'No matching connections' : 'No MCP connections yet'}
          >
            {filteredServers.map((server) => {
              if (!server?.id) return null
              const tools = toolsByServer[server.id] || []
              const serverToolsState = toolsStateByServer.get(server.id)
              const isLoadingTools = serverToolsState
                ? serverToolsState.isLoading || serverToolsState.isFetching
                : false

              return (
                <ServerRow
                  key={server.id}
                  server={server}
                  tools={tools}
                  isConnecting={connectingOauthServers.has(server.id)}
                  isLoadingTools={isLoadingTools}
                  isRefreshing={
                    refreshServerMutation.isPending &&
                    refreshServerMutation.variables?.serverId === server.id
                  }
                  discoveryError={
                    serverToolsState?.error
                      ? getUserFacingErrorMessage(serverToolsState.error, "Couldn't load tools")
                      : null
                  }
                  onViewDetails={() => handleViewDetails(server.id)}
                />
              )
            })}
          </SettingsList>
        )}
      </SettingsPanel>

      {canEdit && (
        <McpServerFormModal
          open={showAddModal}
          onOpenChange={setShowAddModal}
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
