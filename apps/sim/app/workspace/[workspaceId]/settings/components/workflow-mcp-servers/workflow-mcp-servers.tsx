'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  ChipTabs,
  cn,
  type ComboboxOption,
  EmptyLine,
  focusRingOutsetClass,
  OverflowText,
  Tooltip,
} from '@sim/emcn'
import { Check, Plus, Server } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { McpIcon } from '@/components/icons'
import { QueryLoadError, ResourceLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { deleteAction, editAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  mcpServerIdParam,
  serverTabParam,
  serverTabUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { CreateApiKeyModal } from '@/app/workspace/[workspaceId]/settings/components/api-keys/components'
import { ConnectClientSection } from '@/app/workspace/[workspaceId]/settings/components/connect-client'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { CreateWorkflowMcpServerModal } from '@/app/workspace/[workspaceId]/settings/components/workflow-mcp-servers/components'
import { workflowMcpAccessHint } from '@/app/workspace/[workspaceId]/settings/components/workflow-mcp-servers/utils'
import { useApiKeys } from '@/hooks/queries/api-keys'
import { useCreateMcpServer } from '@/hooks/queries/mcp'
import {
  useAddWorkflowMcpTool,
  useDeleteWorkflowMcpServer,
  useDeleteWorkflowMcpTool,
  useDeployedWorkflows,
  useUpdateWorkflowMcpServer,
  useUpdateWorkflowMcpTool,
  useWorkflowMcpServer,
  useWorkflowMcpServers,
  type WorkflowMcpServer,
  type WorkflowMcpTool,
} from '@/hooks/queries/workflow-mcp-servers'

const logger = createLogger('WorkflowMcpServers')

const SERVER_TABS = [
  { value: 'details', label: 'Details' },
  { value: 'workflows', label: 'Workflows' },
] as const

interface ServerDetailViewProps {
  canManage: boolean
  /** Why managing is paused (the connection is down): the commands stay, disabled with it. */
  pausedReason?: string
  canChangeVisibility: boolean
  workspaceId: string
  serverId: string
  onBack: () => void
  /** Opens the parent's delete confirmation — the modal lives with the mutation.
   *  Absent until the parent's list resolves, so a deep link never shows an inert Delete. */
  onDelete?: () => void
  isDeleting: boolean
}

type McpClientType = 'sim' | 'cursor' | 'codex' | 'claude-code' | 'claude-desktop' | 'vscode'

const MCP_CLIENT_OPTIONS: { value: McpClientType; label: string }[] = [
  { value: 'cursor', label: 'Cursor' },
  { value: 'codex', label: 'Codex' },
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'claude-desktop', label: 'Claude Desktop' },
  { value: 'vscode', label: 'VS Code' },
  { value: 'sim', label: 'Sim' },
]

function ServerDetailView({
  canManage,
  pausedReason,
  canChangeVisibility,
  workspaceId,
  serverId,
  onBack,
  onDelete,
  isDeleting,
}: ServerDetailViewProps) {
  const serverQuery = useWorkflowMcpServer(workspaceId, serverId)
  const { isLoading, isFetching, error, refetch } = serverQuery
  const data = readableData(serverQuery)
  const deployedWorkflowsQuery = useDeployedWorkflows(workspaceId)
  const { isLoading: isLoadingWorkflows, error: deployedWorkflowsError } = deployedWorkflowsQuery
  const deployedWorkflows = readableData(deployedWorkflowsQuery) ?? []
  const deleteToolMutation = useDeleteWorkflowMcpTool()
  const addToolMutation = useAddWorkflowMcpTool()
  const updateToolMutation = useUpdateWorkflowMcpTool()
  const updateServerMutation = useUpdateWorkflowMcpServer()

  const apiKeysQuery = useApiKeys(workspaceId, 'workspace')
  const apiKeysData = readableData(apiKeysQuery)
  const [showCreateApiKeyModal, setShowCreateApiKeyModal] = useState(false)

  const existingKeyNames = (apiKeysData?.workspaceKeys ?? []).map((key) => key.name)

  const addToWorkspaceMutation = useCreateMcpServer()
  const [addedToWorkspace, setAddedToWorkspace] = useState(false)
  const addedToWorkspaceTimerRef = useRef<ReturnType<typeof setTimeout>>(null)

  useEffect(() => {
    return () => {
      if (addedToWorkspaceTimerRef.current) {
        clearTimeout(addedToWorkspaceTimerRef.current)
      }
    }
  }, [])

  const [activeConfigTab, setActiveConfigTab] = useState<McpClientType>('cursor')
  const [toolToDelete, setToolToDelete] = useState<WorkflowMcpTool | null>(null)
  const [toolToView, setToolToView] = useState<WorkflowMcpTool | null>(null)
  const [editingDescription, setEditingDescription] = useState<string>('')
  const [editingParameterDescriptions, setEditingParameterDescriptions] = useState<
    Record<string, string>
  >({})
  const [showAddWorkflow, setShowAddWorkflow] = useState(false)
  const [showEditServer, setShowEditServer] = useState(false)
  const [editServerName, setEditServerName] = useState('')
  const [editServerDescription, setEditServerDescription] = useState('')
  const [editServerIsPublic, setEditServerIsPublic] = useState(false)
  const [activeServerTab, setActiveServerTab] = useQueryState(serverTabParam.key, {
    ...serverTabParam.parser,
    ...serverTabUrlKeys,
  })

  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null)

  const mcpServerUrl = `${getBaseUrl()}/api/mcp/serve/${serverId}`

  const handleOpenToolEdit = (tool: WorkflowMcpTool) => {
    setToolToView(tool)
    setEditingDescription(tool.toolDescription || '')
    const schema = tool.parameterSchema as
      { properties?: Record<string, { type?: string; description?: string }> } | undefined
    const properties = schema?.properties
    if (properties) {
      const descriptions: Record<string, string> = {}
      for (const [name, prop] of Object.entries(properties)) {
        descriptions[name] = prop.description || ''
      }
      setEditingParameterDescriptions(descriptions)
    } else {
      setEditingParameterDescriptions({})
    }
  }

  const handleDeleteTool = async () => {
    if (!toolToDelete) return
    await deleteToolMutation.mutateAsync({
      workspaceId,
      serverId,
      toolId: toolToDelete.id,
    })
  }

  const handleAddWorkflow = async () => {
    if (!selectedWorkflowId) return
    try {
      await addToolMutation.mutateAsync({
        workspaceId,
        serverId,
        workflowId: selectedWorkflowId,
      })
      setShowAddWorkflow(false)
      setSelectedWorkflowId(null)
      setActiveServerTab('workflows')
    } catch (err) {
      logger.error('Failed to add workflow:', err)
    }
  }

  const handleSaveToolEdit = async () => {
    if (!toolToView) return
    try {
      const currentSchema = toolToView.parameterSchema as Record<string, unknown>
      const currentProperties = (currentSchema?.properties || {}) as Record<
        string,
        { type?: string; description?: string }
      >
      const updatedProperties: Record<string, { type?: string; description?: string }> = {}

      for (const [name, prop] of Object.entries(currentProperties)) {
        updatedProperties[name] = {
          ...prop,
          description: editingParameterDescriptions[name]?.trim() || undefined,
        }
      }

      const updatedSchema = {
        ...currentSchema,
        properties: updatedProperties,
      }

      await updateToolMutation.mutateAsync({
        workspaceId,
        serverId,
        toolId: toolToView.id,
        toolDescription: editingDescription.trim(),
        parameterSchema: updatedSchema,
      })
      setToolToView(null)
      setEditingDescription('')
      setEditingParameterDescriptions({})
    } catch (err) {
      logger.error('Failed to update tool:', err)
      toastError("Couldn't save workflow", err)
    }
  }

  const isSaveToolDisabled = (() => {
    if (updateToolMutation.isPending) return true
    if (!toolToView) return true

    const descriptionChanged = editingDescription.trim() !== (toolToView.toolDescription || '')

    const schema = toolToView.parameterSchema as
      { properties?: Record<string, { type?: string; description?: string }> } | undefined
    const properties = schema?.properties || {}
    const paramDescriptionsChanged = Object.keys(properties).some((name) => {
      const original = properties[name]?.description || ''
      const edited = editingParameterDescriptions[name]?.trim() || ''
      return original !== edited
    })

    return !descriptionChanged && !paramDescriptionsChanged
  })()

  const tools = useMemo(() => data?.tools ?? [], [data?.tools])

  const availableWorkflows = useMemo(() => {
    const existingWorkflowIds = new Set(tools.map((t) => t.workflowId))
    return deployedWorkflows.filter((w) => !existingWorkflowIds.has(w.id))
  }, [deployedWorkflows, tools])
  const canAddWorkflow = availableWorkflows.length > 0

  const workflowOptions: ComboboxOption[] = useMemo(() => {
    return availableWorkflows.map((w) => ({
      label: w.name,
      value: w.id,
    }))
  }, [availableWorkflows])

  const getConfigSnippet = useCallback(
    (client: McpClientType, isPublic: boolean, serverName: string): string => {
      const safeName = serverName
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, '')

      if (client === 'sim') {
        return ''
      }

      if (client === 'claude-code') {
        if (isPublic) {
          return `claude mcp add "${safeName}" --url "${mcpServerUrl}"`
        }
        return `claude mcp add "${safeName}" --url "${mcpServerUrl}" --header "X-API-Key:$SIM_API_KEY"`
      }

      if (client === 'codex') {
        return [
          `[mcp_servers."${safeName}"]`,
          `url = "${mcpServerUrl}"`,
          ...(isPublic ? [] : ['env_http_headers = { "X-API-Key" = "SIM_API_KEY" }']),
        ].join('\n')
      }

      if (client === 'cursor') {
        const cursorConfig = isPublic
          ? { url: mcpServerUrl }
          : { url: mcpServerUrl, headers: { 'X-API-Key': '$SIM_API_KEY' } }

        return JSON.stringify({ mcpServers: { [safeName]: cursorConfig } }, null, 2)
      }

      const mcpRemoteArgs = isPublic
        ? ['-y', 'mcp-remote', mcpServerUrl]
        : ['-y', 'mcp-remote', mcpServerUrl, '--header', 'X-API-Key:$SIM_API_KEY']

      const baseServerConfig = {
        command: 'npx',
        args: mcpRemoteArgs,
      }

      if (client === 'vscode') {
        return JSON.stringify(
          {
            servers: {
              [safeName]: {
                type: 'stdio',
                ...baseServerConfig,
              },
            },
          },
          null,
          2
        )
      }

      return JSON.stringify(
        {
          mcpServers: {
            [safeName]: baseServerConfig,
          },
        },
        null,
        2
      )
    },
    [mcpServerUrl]
  )

  const handleOpenEditServer = useCallback(() => {
    if (data?.server) {
      setEditServerName(data.server.name)
      setEditServerDescription(data.server.description || '')
      setEditServerIsPublic(data.server.isPublic)
      setShowEditServer(true)
    }
  }, [data?.server])

  const handleSaveServerEdit = async () => {
    if (!editServerName.trim()) return
    try {
      await updateServerMutation.mutateAsync({
        workspaceId,
        serverId,
        name: editServerName.trim(),
        description: editServerDescription.trim() || undefined,
        isPublic: editServerIsPublic,
      })
      setShowEditServer(false)
    } catch (err) {
      logger.error('Failed to update server:', err)
      toastError("Couldn't save server", err)
    }
  }

  const getCursorInstallUrl = useCallback(
    (isPublic: boolean, serverName: string): string => {
      const safeName = serverName
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, '')

      const config = isPublic
        ? { url: mcpServerUrl }
        : { url: mcpServerUrl, headers: { 'X-API-Key': '$SIM_API_KEY' } }

      const base64Config = btoa(JSON.stringify(config))
      return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(safeName)}&config=${encodeURIComponent(base64Config)}`
    },
    [mcpServerUrl]
  )

  if (isLoading) {
    return <SettingsPanel back={{ onSelect: onBack }} />
  }

  if (!data) {
    return (
      <SettingsPanel back={{ onSelect: onBack }}>
        <QueryLoadError
          query={{ error, isFetching, refetch }}
          fallback="Couldn't load server details"
        />
      </SettingsPanel>
    )
  }

  const { server } = data

  return (
    <>
      <SettingsPanel
        back={{ onSelect: onBack }}
        title={server.name}
        actions={
          canManage
            ? [
                editAction(handleOpenEditServer, {
                  disabled: Boolean(pausedReason),
                  disabledReason: pausedReason,
                }),
                {
                  label: 'Add workflow',
                  icon: Plus,
                  variant: 'primary',
                  onSelect: () => setShowAddWorkflow(true),
                  disabled: !canAddWorkflow || Boolean(pausedReason),
                  disabledReason: pausedReason
                    ? pausedReason
                    : canAddWorkflow
                      ? undefined
                      : isLoadingWorkflows
                        ? 'Workflows are loading'
                        : deployedWorkflows.length > 0
                          ? 'All deployed workflows have been added to this server'
                          : 'Deploy a workflow first',
                },
                ...(onDelete
                  ? [
                      deleteAction(onDelete, {
                        label: isDeleting ? 'Deleting…' : 'Delete',
                        disabled: isDeleting || Boolean(pausedReason),
                        disabledReason: pausedReason,
                      }),
                    ]
                  : []),
              ]
            : []
        }
      >
        {error && (
          <QueryLoadError
            query={{ error, isFetching, refetch }}
            fallback="Couldn't load server details"
          />
        )}
        {deployedWorkflowsError && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(
              deployedWorkflowsError,
              "Couldn't load deployed workflows"
            )}
            isRetrying={deployedWorkflowsQuery.isFetching}
            onRetry={() => void deployedWorkflowsQuery.refetch()}
          />
        )}
        <ChipTabs
          aria-label='Server views'
          options={SERVER_TABS}
          value={activeServerTab}
          onChange={(value) => void setActiveServerTab(value)}
        />

        {activeServerTab === 'workflows' && (
          <SettingsList
            title='Workflows'
            empty={
              deployedWorkflows.length === 0 && !isLoadingWorkflows && !deployedWorkflowsError
                ? 'Deploy a workflow first to add it to this server'
                : 'No workflows yet'
            }
          >
            {tools.map((tool) =>
              canManage ? (
                <ActivityRow
                  key={tool.id}
                  title={tool.toolName}
                  detail={tool.toolDescription || undefined}
                  disabled={Boolean(pausedReason)}
                  onOpen={() => handleOpenToolEdit(tool)}
                  actions={
                    <SettingsRowActions
                      subject={tool.toolName}
                      actions={[
                        deleteAction(() => setToolToDelete(tool), {
                          label: 'Remove',
                          disabled: deleteToolMutation.isPending || Boolean(pausedReason),
                          disabledReason: pausedReason,
                        }),
                      ]}
                    />
                  }
                />
              ) : (
                <ActivityRow
                  key={tool.id}
                  readOnly
                  title={tool.toolName}
                  detail={tool.toolDescription || undefined}
                />
              )
            )}
          </SettingsList>
        )}

        {activeServerTab === 'details' && (
          <>
            <SettingsSection label='Server'>
              <SettingsField label='Transport'>Streamable-HTTP</SettingsField>
              <SettingsField label='Access'>{server.isPublic ? 'Public' : 'Private'}</SettingsField>

              {server.description?.trim() && (
                <SettingsField label='Description'>{server.description}</SettingsField>
              )}

              <SettingsField label='URL' breakAll>
                {mcpServerUrl}
              </SettingsField>
            </SettingsSection>

            <SettingsSection label='Connect an app'>
              <ConnectClientSection
                clients={MCP_CLIENT_OPTIONS}
                value={activeConfigTab}
                onChange={setActiveConfigTab}
                config={
                  activeConfigTab === 'sim'
                    ? null
                    : {
                        kind: 'code',
                        code: getConfigSnippet(activeConfigTab, server.isPublic, server.name),
                        language:
                          activeConfigTab === 'claude-code'
                            ? 'bash'
                            : activeConfigTab === 'codex'
                              ? 'toml'
                              : 'json',
                        overlay: activeConfigTab === 'cursor' && (
                          <a
                            href={getCursorInstallUrl(server.isPublic, server.name)}
                            className={cn(
                              'absolute top-1.5 right-2 inline-flex rounded-md bg-[var(--surface-5)] ring-[length:var(--border-width)] ring-[var(--border)]',
                              focusRingOutsetClass
                            )}
                          >
                            <img
                              src='https://cursor.com/deeplink/mcp-install-dark.svg'
                              alt='Add to Cursor'
                              className='h-6.5 rounded-md align-middle'
                            />
                          </a>
                        ),
                      }
                }
                hint={
                  activeConfigTab === 'sim' ||
                  (server.isPublic && activeConfigTab !== 'codex') ? undefined : (
                    <>
                      {activeConfigTab === 'codex' && server.isPublic && (
                        <>
                          Add this to <span className='font-mono'>~/.codex/config.toml</span>
                        </>
                      )}
                      {!server.isPublic && (
                        <>
                          {activeConfigTab === 'codex' ? (
                            <>
                              Add this to <span className='font-mono'>~/.codex/config.toml</span>{' '}
                              and set the SIM_API_KEY environment variable to a Sim API key
                            </>
                          ) : (
                            'Replace $SIM_API_KEY with a Sim API key'
                          )}
                          {canManage && (
                            <>
                              , or{' '}
                              <Tooltip.Root>
                                <Tooltip.Trigger asChild>
                                  <button
                                    type='button'
                                    aria-disabled={pausedReason ? true : undefined}
                                    onClick={() => {
                                      if (!pausedReason) setShowCreateApiKeyModal(true)
                                    }}
                                    className={cn(
                                      'underline',
                                      pausedReason
                                        ? 'cursor-not-allowed text-[var(--text-muted)]'
                                        : 'hover-hover:text-[var(--text-primary)]'
                                    )}
                                  >
                                    create one now
                                  </button>
                                </Tooltip.Trigger>
                                {pausedReason && <Tooltip.Content>{pausedReason}</Tooltip.Content>}
                              </Tooltip.Root>
                            </>
                          )}
                        </>
                      )}
                    </>
                  )
                }
              >
                {activeConfigTab === 'sim' && (
                  <div className='flex flex-col gap-2'>
                    <SettingsRow
                      label='Workspace MCP tools'
                      description="Use this server in this workspace's MCP block"
                    >
                      <Chip
                        variant='border-shadow'
                        leftIcon={addedToWorkspace ? Check : Server}
                        disabled={addToWorkspaceMutation.isPending || addedToWorkspace}
                        onClick={async () => {
                          try {
                            const headers: Record<string, string> = server.isPublic
                              ? {}
                              : { 'X-API-Key': '{{SIM_API_KEY}}' }
                            await addToWorkspaceMutation.mutateAsync({
                              workspaceId,
                              config: {
                                name: server.name,
                                transport: 'streamable-http',
                                url: mcpServerUrl,
                                timeout: 30000,
                                headers,
                                enabled: true,
                              },
                            })
                            setAddedToWorkspace(true)
                            addedToWorkspaceTimerRef.current = setTimeout(
                              () => setAddedToWorkspace(false),
                              3000
                            )
                          } catch (err) {
                            logger.error('Failed to add server to workspace:', err)
                          }
                        }}
                      >
                        {addToWorkspaceMutation.isPending
                          ? 'Adding…'
                          : addedToWorkspace
                            ? 'Added to workspace'
                            : 'Add to workspace'}
                      </Chip>
                    </SettingsRow>
                    {addToWorkspaceMutation.isError && (
                      <p className='text-caption text-[var(--text-error)]'>
                        {getUserFacingErrorMessage(
                          addToWorkspaceMutation.error,
                          "Couldn't add server. Try again."
                        )}
                      </p>
                    )}
                  </div>
                )}
              </ConnectClientSection>
            </SettingsSection>
          </>
        )}
      </SettingsPanel>
      {canManage && (
        <ChipConfirmModal
          open={!!toolToDelete}
          onOpenChange={(open) => !open && setToolToDelete(null)}
          title='Remove workflow'
          text={[
            { text: toolToDelete?.toolName ?? 'This workflow', bold: true },
            ' leaves this server but stays deployed, and you can add it back later',
          ]}
          confirm={{
            label: 'Remove',
            onClick: handleDeleteTool,
            pendingLabel: 'Removing…',
          }}
        />
      )}
      {canManage && (
        <ChipModal
          open={!!toolToView}
          onOpenChange={(open) => {
            if (!open) {
              setToolToView(null)
              setEditingDescription('')
              setEditingParameterDescriptions({})
            }
          }}
          srTitle={toolToView?.toolName ?? 'Edit tool'}
        >
          <ChipModalHeader onClose={() => setToolToView(null)}>
            {toolToView?.toolName}
          </ChipModalHeader>
          <ChipModalBody>
            <ChipModalField
              type='textarea'
              title='Description'
              value={editingDescription}
              onChange={setEditingDescription}
              minHeight={80}
            />

            <ChipModalField type='custom' title='Parameters'>
              {(() => {
                const schema = toolToView?.parameterSchema as
                  | { properties?: Record<string, { type?: string; description?: string }> }
                  | undefined
                const properties = schema?.properties
                const hasParams = properties && Object.keys(properties).length > 0
                return hasParams ? (
                  <div className='flex flex-col gap-3'>
                    {Object.entries(properties).map(([name, prop]) => (
                      <div key={name} className='flex flex-col gap-2'>
                        <div className='flex min-w-0 items-center gap-2'>
                          <OverflowText
                            label={name}
                            className='text-sm text-[var(--text-primary)]'
                          />
                          <Badge>{prop.type || 'any'}</Badge>
                        </div>
                        <ChipInput
                          aria-label={`Description for ${name}`}
                          value={editingParameterDescriptions[name] || ''}
                          onChange={(e) =>
                            setEditingParameterDescriptions((prev) => ({
                              ...prev,
                              [name]: e.target.value,
                            }))
                          }
                          placeholder='Description'
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyLine>No inputs for this workflow</EmptyLine>
                )
              })()}
            </ChipModalField>
          </ChipModalBody>
          <ChipModalFooter
            onCancel={() => setToolToView(null)}
            primaryAction={{
              label: updateToolMutation.isPending ? 'Saving…' : 'Save',
              onClick: () => void handleSaveToolEdit(),
              disabled: isSaveToolDisabled,
            }}
          />
        </ChipModal>
      )}
      {canManage && (
        <ChipModal
          open={showAddWorkflow}
          onOpenChange={(open) => {
            if (!open) {
              setShowAddWorkflow(false)
              setSelectedWorkflowId(null)
            }
          }}
          srTitle='Add workflow'
        >
          <ChipModalHeader
            onClose={() => {
              setShowAddWorkflow(false)
              setSelectedWorkflowId(null)
            }}
          >
            Add workflow
          </ChipModalHeader>
          <ChipModalBody>
            <ChipModalField type='custom' title='Workflow'>
              <ChipDropdown
                options={workflowOptions}
                value={selectedWorkflowId || undefined}
                onChange={(value: string) => setSelectedWorkflowId(value)}
                placeholder='Select a workflow'
                searchable
                searchPlaceholder='Search workflows…'
                disabled={addToolMutation.isPending}
                fullWidth
                align='start'
              />
            </ChipModalField>
            <ChipModalError>
              {addToolMutation.isError
                ? getUserFacingErrorMessage(
                    addToolMutation.error,
                    "Couldn't add workflow. Try again."
                  )
                : null}
            </ChipModalError>
          </ChipModalBody>
          <ChipModalFooter
            onCancel={() => {
              setShowAddWorkflow(false)
              setSelectedWorkflowId(null)
            }}
            primaryAction={{
              label: addToolMutation.isPending ? 'Adding…' : 'Add workflow',
              onClick: () => void handleAddWorkflow(),
              disabled: !selectedWorkflowId || addToolMutation.isPending,
            }}
          />
        </ChipModal>
      )}
      {canManage && (
        <ChipModal
          open={showEditServer}
          onOpenChange={(open) => {
            if (!open) {
              setShowEditServer(false)
            }
          }}
          srTitle='Edit server'
        >
          <ChipModalHeader onClose={() => setShowEditServer(false)}>Edit server</ChipModalHeader>
          <ChipModalBody>
            <ChipModalField
              type='input'
              title='Server name'
              required
              value={editServerName}
              onChange={setEditServerName}
            />
            <ChipModalField
              type='textarea'
              title='Description'
              value={editServerDescription}
              onChange={setEditServerDescription}
              minHeight={60}
            />
            <ChipModalField
              type='custom'
              title='Access'
              hint={workflowMcpAccessHint(editServerIsPublic)}
            >
              {(aria) => (
                <ChipSwitch
                  {...aria}
                  value={editServerIsPublic ? 'public' : 'private'}
                  onChange={(value) => setEditServerIsPublic(value === 'public')}
                  disabled={!canChangeVisibility}
                  options={[
                    { value: 'private', label: 'Private' },
                    { value: 'public', label: 'Public' },
                  ]}
                />
              )}
            </ChipModalField>
          </ChipModalBody>
          <ChipModalFooter
            onCancel={() => setShowEditServer(false)}
            primaryAction={{
              label: updateServerMutation.isPending ? 'Saving…' : 'Save',
              onClick: () => void handleSaveServerEdit(),
              disabled:
                !editServerName.trim() ||
                updateServerMutation.isPending ||
                (editServerName === server.name &&
                  editServerDescription === (server.description || '') &&
                  editServerIsPublic === server.isPublic),
            }}
          />
        </ChipModal>
      )}
      {canManage && (
        <CreateApiKeyModal
          open={showCreateApiKeyModal}
          onOpenChange={setShowCreateApiKeyModal}
          workspaceId={workspaceId}
          existingKeyNames={existingKeyNames}
          allowPersonalApiKeys={false}
          canManageWorkspaceKeys
          defaultKeyType='workspace'
          fullAccessOnly
        />
      )}
    </>
  )
}

/**
 * MCP Servers settings component.
 * Allows users to create and manage MCP servers that expose workflows as tools.
 */
export function WorkflowMcpServers() {
  const params = useParams()
  const workspaceId = params.workspaceId as string
  const workspacePermissions = useUserPermissionsContext()
  const canAdmin = canMutateWorkspaceSettingsSection(
    'workflow-mcp-servers',
    workspaceRoleCapabilities(workspacePermissions)
  )
  const { editPausedReason } = workspacePermissions

  const serversQuery = useWorkflowMcpServers(workspaceId)
  const { isLoading, isFetching, error, refetch } = serversQuery
  const serversData = readableData(serversQuery)
  const servers = serversData ?? []
  const deployedWorkflowsQuery = useDeployedWorkflows(workspaceId)
  const deployedWorkflows = readableData(deployedWorkflowsQuery) ?? []
  const deleteServerMutation = useDeleteWorkflowMcpServer()

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [showAddModal, setShowAddModal] = useState(false)
  const subview = useSettingsSubview({ idParam: mcpServerIdParam.key })
  const selectedServerId = subview.id
  const [serverToDelete, setServerToDelete] = useState<WorkflowMcpServer | null>(null)
  const [deletingServers, setDeletingServers] = useState<Set<string>>(() => new Set())
  /** Cleared alongside the server id on close so the tab never lingers on the list URL. */
  const [, setServerTab] = useQueryState(serverTabParam.key, {
    ...serverTabParam.parser,
    ...serverTabUrlKeys,
  })

  const filteredServers = useMemo(() => {
    if (!searchTerm.trim()) return servers
    const search = searchTerm.toLowerCase()
    return servers.filter((server) => server.name.toLowerCase().includes(search))
  }, [servers, searchTerm])

  const workflowOptions: ComboboxOption[] = useMemo(() => {
    return deployedWorkflows.map((w) => ({
      label: w.name,
      value: w.id,
    }))
  }, [deployedWorkflows])

  const handleDeleteServer = async () => {
    if (!serverToDelete) return
    const serverId = serverToDelete.id
    setDeletingServers((prev) => new Set(prev).add(serverId))
    try {
      await deleteServerMutation.mutateAsync({ workspaceId, serverId })
      // Deleting from the detail view leaves a dead id in the URL; on reload the
      // detail branch mounts against a server that no longer exists.
      if (selectedServerId === serverId) {
        void setServerTab(null, { history: 'replace' })
        subview.close()
      }
    } finally {
      setDeletingServers((prev) => {
        const next = new Set(prev)
        next.delete(serverId)
        return next
      })
    }
  }

  const showNoResults = searchTerm.trim() && filteredServers.length === 0 && servers.length > 0

  /**
   * Render the detail view only while the id can still resolve — while the
   * list loads (a fresh deep link) or when the server exists in it. A stale id
   * (deleted server restored from an old history entry or a dead link) falls
   * back to the list instead of a failed detail view; the lingering param is
   * harmless and gets overwritten by the next selection. Closing returns to the
   * list's own entry, so Back leaves the section rather than reopening the detail view.
   */
  const selectedServerResolves =
    selectedServerId !== null && (isLoading || servers.some((s) => s.id === selectedServerId))

  // Delete lives in the detail header only; list rows open the detail.
  const deleteConfirmModal = canAdmin ? (
    <ChipConfirmModal
      open={!!serverToDelete}
      onOpenChange={(open) => !open && setServerToDelete(null)}
      title='Delete MCP server'
      text={[
        { text: serverToDelete?.name ?? 'This server', bold: true },
        ' stops serving its tools to every connected client. This cannot be undone',
      ]}
      confirm={{ label: 'Delete', onClick: handleDeleteServer }}
    />
  ) : null

  if (selectedServerId && selectedServerResolves) {
    const selectedServer = servers.find((s) => s.id === selectedServerId)
    return (
      <>
        <ServerDetailView
          canManage={canAdmin}
          pausedReason={editPausedReason}
          canChangeVisibility={workspacePermissions.canAdmin}
          workspaceId={workspaceId}
          serverId={selectedServerId}
          onBack={() => {
            void setServerTab(null, { history: 'replace' })
            subview.close()
          }}
          onDelete={selectedServer ? () => setServerToDelete(selectedServer) : undefined}
          isDeleting={deletingServers.has(selectedServerId)}
        />
        {deleteConfirmModal}
      </>
    )
  }

  const actions: SettingsAction[] =
    canAdmin && !isLoading && serversData !== undefined
      ? [
          {
            label: 'New server',
            icon: Plus,
            variant: 'primary',
            disabled: Boolean(editPausedReason),
            disabledReason: editPausedReason,
            onSelect: () => setShowAddModal(true),
          },
        ]
      : []

  return (
    <>
      <SettingsPanel
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search servers…',
        }}
        actions={actions}
      >
        {error && (
          <QueryLoadError
            query={{ error, isFetching, refetch }}
            fallback="Couldn't load MCP servers"
          />
        )}
        {!serversData || isLoading ? null : showNoResults ? (
          <EmptyLine>No matching servers</EmptyLine>
        ) : (
          <SettingsList title='Servers' empty='No published servers yet'>
            {filteredServers.map((server) => {
              const count = server.toolCount || 0
              return (
                <ActivityRow
                  key={server.id}
                  leading={<McpIcon />}
                  title={server.name}
                  detail={`${count} tool${count !== 1 ? 's' : ''}`}
                  textMetadata={server.isPublic ? <Badge>Public</Badge> : undefined}
                  onOpen={() => {
                    // A lingering ?server-tab= (dead deep link) must not re-target the next open — reset it in the same batched push.
                    void setServerTab(null)
                    subview.open(server.id)
                  }}
                />
              )
            })}
          </SettingsList>
        )}
      </SettingsPanel>

      {canAdmin && (
        <CreateWorkflowMcpServerModal
          open={showAddModal}
          onOpenChange={setShowAddModal}
          workspaceId={workspaceId}
          workflowOptions={workflowOptions}
          canChangeVisibility={workspacePermissions.canAdmin}
        />
      )}
    </>
  )
}
