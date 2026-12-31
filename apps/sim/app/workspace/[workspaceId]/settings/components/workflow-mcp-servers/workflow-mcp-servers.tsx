'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityRow,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipTabs,
  ChipTextarea,
  cn,
  type ComboboxOption,
  EmptyLine,
  focusRingOutsetClass,
  OverflowText,
} from '@sim/emcn'
import { ArrowUpRight, Check, Plus, Server } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsField } from '@/components/settings/settings-field'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import { countLabel } from '@/lib/core/utils/count-label'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import {
  mcpServerIdParam,
  serverTabParam,
  serverTabUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { CreateApiKeyModal } from '@/app/workspace/[workspaceId]/settings/components/api-keys/create-api-key-modal'
import { ConnectClientSection } from '@/app/workspace/[workspaceId]/settings/components/connect-client'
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

/** A server name as an MCP client config key: lowercase, hyphens for spaces, nothing else. */
function mcpServerSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
}

const ACCESS_OPTIONS = [
  { value: 'private', label: 'Private' },
  { value: 'public', label: 'Public' },
]

/** A published server's editable settings. */
interface ServerDraft {
  name: string
  description: string
  isPublic: boolean
}

const SERVER_TABS = [
  { value: 'details', label: 'Details' },
  { value: 'workflows', label: 'Workflows' },
] as const

interface ServerDetailViewProps {
  canManage: boolean
  workspaceId: string
  serverId: string
  onBack: () => void
  /** Opens the parent's delete confirmation — the modal lives with the mutation.
   *  Absent until the parent's list resolves, so a deep link never shows an inert Delete. */
  onDelete?: () => void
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
  workspaceId,
  serverId,
  onBack,
  onDelete,
}: ServerDetailViewProps) {
  const serverQuery = useWorkflowMcpServer(workspaceId, serverId)
  const { isLoading, error } = serverQuery
  const data = readableData(serverQuery)
  const deployedWorkflowsQuery = useDeployedWorkflows(workspaceId)
  const { isLoading: isLoadingWorkflows, error: deployedWorkflowsError } = deployedWorkflowsQuery
  const loadedWorkflows = readableData(deployedWorkflowsQuery)
  const deployedWorkflows = loadedWorkflows ?? []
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
  const [draft, setDraft] = useState<ServerDraft | null>(null)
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
    await addToolMutation.mutateAsync({
      workspaceId,
      serverId,
      workflowId: selectedWorkflowId,
    })
    void setActiveServerTab('workflows')
  }

  const handleSaveToolEdit = async () => {
    if (!toolToView) return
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

    await updateToolMutation.mutateAsync({
      workspaceId,
      serverId,
      toolId: toolToView.id,
      toolDescription: editingDescription.trim(),
      parameterSchema: { ...currentSchema, properties: updatedProperties },
    })
  }

  const isSaveToolDisabled = (() => {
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

  const getConfigSnippet = (
    client: McpClientType,
    isPublic: boolean,
    serverName: string
  ): string => {
    const safeName = mcpServerSlug(serverName)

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
  }

  const savedServer = data?.server
  const originalDraft: ServerDraft | null = savedServer
    ? {
        name: savedServer.name,
        description: savedServer.description || '',
        isPublic: savedServer.isPublic,
      }
    : null
  const currentDraft = draft ?? originalDraft
  const isDirty = Boolean(
    draft &&
    originalDraft &&
    (draft.name !== originalDraft.name ||
      draft.description !== originalDraft.description ||
      draft.isPublic !== originalDraft.isPublic)
  )

  // Called before every early return — a hook after a gate is skipped on gated renders.
  const guard = useSettingsUnsavedGuard({
    isDirty,
    navigationBlocked: updateServerMutation.isPending,
    onDiscard: () => setDraft(null),
  })

  const handleSaveServer = async () => {
    if (!draft || !draft.name.trim()) return
    try {
      await updateServerMutation.mutateAsync({
        workspaceId,
        serverId,
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        isPublic: draft.isPublic,
      })
      setDraft(null)
    } catch (error) {
      toastError("Couldn't save server", error)
    }
  }

  const getCursorInstallUrl = (isPublic: boolean, serverName: string): string => {
    const safeName = mcpServerSlug(serverName)

    const config = isPublic
      ? { url: mcpServerUrl }
      : { url: mcpServerUrl, headers: { 'X-API-Key': '$SIM_API_KEY' } }

    const base64Config = btoa(JSON.stringify(config))
    return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(safeName)}&config=${encodeURIComponent(base64Config)}`
  }

  const back = { onSelect: () => guard.guardBack(onBack) }

  if (isLoading) {
    return <SettingsPanel back={back} />
  }

  if (!data || !currentDraft) {
    return (
      <SettingsPanel back={back}>
        <QueryLoadError query={serverQuery} fallback="Couldn't load server details" />
      </SettingsPanel>
    )
  }

  const { server } = data

  return (
    <>
      <SettingsPanel
        back={back}
        title={server.name}
        tabs={
          <ChipTabs
            aria-label='Server views'
            options={SERVER_TABS}
            value={activeServerTab}
            onChange={(value) => void setActiveServerTab(value)}
          />
        }
        actions={
          canManage
            ? [
                {
                  label: 'Add workflow',
                  icon: Plus,
                  onSelect: () => setShowAddWorkflow(true),
                  disabled: !canAddWorkflow,
                  disabledReason: canAddWorkflow
                    ? undefined
                    : !loadedWorkflows
                      ? "Workflows haven't loaded"
                      : deployedWorkflows.length > 0
                        ? 'All deployed workflows are on this server'
                        : 'Deploy a workflow first',
                },
                ...saveDiscardActions({
                  dirty: isDirty,
                  saving: updateServerMutation.isPending,
                  onSave: () => void handleSaveServer(),
                  onDiscard: () => setDraft(null),
                  saveDisabled: !currentDraft.name.trim(),
                  saveDisabledReason: currentDraft.name.trim()
                    ? undefined
                    : 'Name the server first',
                }),
                ...(onDelete ? [deleteAction(onDelete)] : []),
              ]
            : []
        }
      >
        {error && <QueryLoadError query={serverQuery} fallback="Couldn't load server details" />}
        {deployedWorkflowsError && (
          <QueryLoadError
            query={deployedWorkflowsQuery}
            fallback="Couldn't load deployed workflows"
          />
        )}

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
                  onOpen={() => handleOpenToolEdit(tool)}
                  actions={
                    <SettingsRowActions
                      subject={tool.toolName}
                      actions={[deleteAction(() => setToolToDelete(tool), { label: 'Remove' })]}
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
              {canManage ? (
                <>
                  <SettingsField label='Name' htmlFor='workflow-mcp-server-name'>
                    <ChipInput
                      id='workflow-mcp-server-name'
                      value={currentDraft.name}
                      onChange={(e) => setDraft({ ...currentDraft, name: e.target.value })}
                      disabled={updateServerMutation.isPending}
                      autoComplete='off'
                    />
                  </SettingsField>
                  <SettingsField label='Description' htmlFor='workflow-mcp-server-description'>
                    <ChipTextarea
                      id='workflow-mcp-server-description'
                      rows={3}
                      value={currentDraft.description}
                      onChange={(e) => setDraft({ ...currentDraft, description: e.target.value })}
                      disabled={updateServerMutation.isPending}
                    />
                  </SettingsField>
                </>
              ) : (
                server.description?.trim() && (
                  <SettingsField label='Description'>{server.description}</SettingsField>
                )
              )}
              <SettingsField label='Transport'>Streamable HTTP</SettingsField>
              {canManage ? (
                <SettingsRow
                  label='Access'
                  description={workflowMcpAccessHint(currentDraft.isPublic)}
                >
                  <div className='w-45'>
                    <ChipDropdown
                      aria-label='Access'
                      fullWidth
                      value={currentDraft.isPublic ? 'public' : 'private'}
                      onChange={(value) =>
                        setDraft({ ...currentDraft, isPublic: value === 'public' })
                      }
                      options={ACCESS_OPTIONS}
                      disabled={updateServerMutation.isPending}
                    />
                  </div>
                </SettingsRow>
              ) : (
                <SettingsField label='Access'>
                  {server.isPublic ? 'Public' : 'Private'}
                </SettingsField>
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
                          <ChipLink
                            href={getCursorInstallUrl(server.isPublic, server.name)}
                            variant='border-shadow'
                            leftIcon={ArrowUpRight}
                            className='absolute top-1.5 right-2'
                          >
                            Add to Cursor
                          </ChipLink>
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
                              <button
                                type='button'
                                onClick={() => setShowCreateApiKeyModal(true)}
                                className={cn(
                                  'underline hover-hover:text-[var(--text-primary)]',
                                  focusRingOutsetClass
                                )}
                              >
                                create one now
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </>
                  )
                }
              >
                {activeConfigTab === 'sim' && (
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
                          toastError("Couldn't add server", err)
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
          title={`Remove ${toolToDelete?.toolName ?? 'workflow'}`}
          text='It stays deployed and can be added back later'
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
              label: 'Save',
              pendingLabel: 'Saving…',
              onClick: handleSaveToolEdit,
              errorFallback: "Couldn't save workflow. Try again",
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
              {(aria) => (
                <ChipDropdown
                  {...aria}
                  options={workflowOptions}
                  value={selectedWorkflowId || undefined}
                  onChange={(value: string) => setSelectedWorkflowId(value)}
                  placeholder='Select workflow'
                  searchable
                  searchPlaceholder='Search workflows…'
                  disabled={addToolMutation.isPending}
                  fullWidth
                  align='start'
                />
              )}
            </ChipModalField>
          </ChipModalBody>
          <ChipModalFooter
            onCancel={() => {
              setShowAddWorkflow(false)
              setSelectedWorkflowId(null)
            }}
            primaryAction={{
              label: 'Add workflow',
              pendingLabel: 'Adding…',
              onClick: handleAddWorkflow,
              errorFallback: "Couldn't add workflow. Try again",
              disabled: !selectedWorkflowId,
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

  const serversQuery = useWorkflowMcpServers(workspaceId)
  const { isLoading, error } = serversQuery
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
  /** Cleared alongside the server id on close so the tab never lingers on the list URL. */
  const [, setServerTab] = useQueryState(serverTabParam.key, {
    ...serverTabParam.parser,
    ...serverTabUrlKeys,
  })

  const normalizedSearch = searchTerm.trim().toLowerCase()
  const filteredServers = useMemo(
    () =>
      normalizedSearch
        ? servers.filter((server) => server.name.toLowerCase().includes(normalizedSearch))
        : servers,
    [servers, normalizedSearch]
  )

  const workflowOptions: ComboboxOption[] = useMemo(() => {
    return deployedWorkflows.map((w) => ({
      label: w.name,
      value: w.id,
    }))
  }, [deployedWorkflows])

  const handleDeleteServer = async () => {
    if (!serverToDelete) return
    const serverId = serverToDelete.id
    await deleteServerMutation.mutateAsync({ workspaceId, serverId })
    // Deleting from the detail view leaves a dead id in the URL; on reload the
    // detail branch mounts against a server that no longer exists.
    if (selectedServerId === serverId) {
      void setServerTab(null, { history: 'replace' })
      subview.close()
    }
  }

  const showNoResults =
    normalizedSearch !== '' && filteredServers.length === 0 && servers.length > 0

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
      title={`Delete ${serverToDelete?.name ?? 'MCP server'}`}
      text='It stops serving its tools to every connected client. This cannot be undone'
      confirm={{ label: 'Delete', onClick: handleDeleteServer, pendingLabel: 'Deleting…' }}
    />
  ) : null

  if (selectedServerId && selectedServerResolves) {
    const selectedServer = servers.find((s) => s.id === selectedServerId)
    return (
      <>
        <ServerDetailView
          key={selectedServerId}
          canManage={canAdmin}
          workspaceId={workspaceId}
          serverId={selectedServerId}
          onBack={() => {
            void setServerTab(null, { history: 'replace' })
            subview.close()
          }}
          onDelete={selectedServer ? () => setServerToDelete(selectedServer) : undefined}
        />
        {deleteConfirmModal}
      </>
    )
  }

  const actions: SettingsAction[] = canAdmin
    ? [
        {
          label: 'New server',
          icon: Plus,
          variant: 'primary',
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
        {error && <QueryLoadError query={serversQuery} fallback="Couldn't load MCP servers" />}
        {!serversData || isLoading ? null : (
          <SettingsList empty={showNoResults ? 'No matching servers' : 'No published servers yet'}>
            {filteredServers.map((server) => {
              const count = server.toolCount || 0
              return (
                <ActivityRow
                  key={server.id}
                  leading={<Server />}
                  title={server.name}
                  detail={countLabel(count, 'tool')}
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
        />
      )}
    </>
  )
}
