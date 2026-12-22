'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { TextField } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { getErrorMessage } from '@sim/utils/errors'
import { toast } from '@/lib/toast/sink'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { McpServerFormModal } from '@/app/(product)/_components/mcp-server-form/mcp-server-form'
import {
  buildEditInitialData,
  formatTransportLabel,
  getRefreshActionState,
  getServerToolsLabel,
} from '@/app/(product)/_components/mcp-server-form/server-status'
import {
  DirectoryBack,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  getIssueBadgeLabel,
  getMcpToolIssue,
  type McpServer,
  useDeleteMcpServer,
  useMcpOauthPopup,
  useMcpServers,
  useMcpServerToolsProbe,
  useMcpToolsQuery,
  useRefreshMcpServer,
  useStoredMcpTools,
  useUpdateMcpServer,
} from '@/app/(product)/_lib/data/mcp'
import { useWorkspaceRole } from '@/app/(product)/_lib/data/workspace-capabilities'
import {
  type HostedMcpServerView,
  hostedMcpAppIdAt,
} from '@/app/(product)/_lib/data/workspace-mcps'
import { ConnectMcp } from '@/app/(product)/o/[organizationId]/connect/_components/connect-mcp/connect-mcp'
import styles from '@/app/(product)/o/[organizationId]/connect/_components/mcp-details/mcp-details.module.css'

interface McpDetailsProps {
  workspaceId: string
  serverId: string
  backHref: string
  onBack: () => void
}

function statusText(server: McpServer) {
  if (server.connectionStatus === 'connected') return 'Connected'
  return getServerToolsLabel([], server.connectionStatus, server.lastError, server.authType)
}

/**
 * One MCP server in Connect (docs/platform-brief.md L483), in the credential page's anatomy: Back,
 * the server as a non-selectable row with Delete, Edit, Refresh and Authorize on its right, then its
 * Details and Tools.
 */
export function McpDetails({ workspaceId, serverId, backHref, onBack }: McpDetailsProps) {
  const servers = useMcpServers(workspaceId)
  const list = servers.data ?? []
  const server = list.find((candidate) => candidate.id === serverId)
  const { canEdit, canAdmin } = useWorkspaceRole(workspaceId)
  const remove = useDeleteMcpServer()
  const refresh = useRefreshMcpServer()
  const update = useUpdateMcpServer()
  const [tab, setTab] = useState<'details' | 'tools'>('details')
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const { connectingServers, startOauthForServer } = useMcpOauthPopup({ workspaceId })
  const manageable = Boolean(server) && canEdit && !server?.managedConnectorId
  const { data: discoveredTools = [], toolsStateByServer } = useMcpToolsQuery(workspaceId)
  const { data: storedTools = [] } = useStoredMcpTools(workspaceId)
  const probe = useMcpServerToolsProbe(workspaceId, serverId, { enabled: manageable })

  const back = (
    <DirectoryBack
      href={backHref}
      onNavigate={(event) => {
        event.preventDefault()
        onBack()
      }}
    />
  )
  if (servers.error)
    return (
      <>
        {back}
        <FailureNotice
          message='Could not load MCP servers'
          retrying={servers.isFetching}
          onRetry={() => void servers.refetch()}
        />
      </>
    )
  if (!server)
    return (
      <>
        {back}
        {servers.data && <EmptyState title='This MCP server is no longer available.' />}
      </>
    )

  const name = server.name || 'Unnamed server'
  const tools = discoveredTools.filter((tool) => tool.serverId === server.id)
  const discovery = toolsStateByServer.get(server.id)
  const toolsError = probe.error ?? discovery?.error ?? null
  const serverStates = list.map((candidate) => ({
    id: candidate.id,
    url: candidate.url,
    connectionStatus: candidate.connectionStatus,
    lastError: candidate.lastError || undefined,
  }))
  const issueFor = (toolName: string) => {
    const stored = storedTools.find(
      (entry) => entry.serverId === server.id && entry.toolName === toolName
    )
    const issue = stored && getMcpToolIssue(stored, serverStates, discoveredTools)
    return issue ? getIssueBadgeLabel(issue) : undefined
  }
  const refreshState = getRefreshActionState({
    mutationStatus: refresh.variables?.serverId === server.id ? refresh.status : 'idle',
    connectionStatus: refresh.data?.status,
    workflowsUpdated: refresh.data?.workflowsUpdated,
  })
  const needsAuthorization = server.authType === 'oauth' && server.connectionStatus !== 'connected'
  const appId = hostedMcpAppIdAt(server.url)

  return (
    <>
      {back}
      <DirectorySubject
        leading={appId ? <BrandMark providerId={appId} /> : <Icon name='I126' />}
        title={name}
        detail={`${formatTransportLabel(server.transport)} · ${statusText(server)}`}
        actions={
          manageable ? (
            <>
              <Button iconLeft='I036' onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button
                iconLeft='I065'
                disabled={refreshState.disabled}
                onClick={() =>
                  void refresh
                    .mutateAsync({ workspaceId, serverId: server.id })
                    .catch((error: unknown) =>
                      toast.error('Failed to refresh MCP server', {
                        description: getErrorMessage(error),
                      })
                    )
                }
              >
                {refreshState.label}
              </Button>
              {needsAuthorization && (
                <Button iconLeft='I030' onClick={() => void startOauthForServer(server.id)}>
                  {connectingServers.has(server.id) ? 'Reopen authorization' : 'Authorize'}
                </Button>
              )}
              <Button
                iconLeft='trash'
                variant='destructive'
                disabled={remove.isPending}
                onClick={() => setDeleting(true)}
              >
                Delete
              </Button>
            </>
          ) : undefined
        }
      />
      <Tabs
        label='MCP server details'
        current={tab}
        onSelect={(next) => {
          if (next === 'details' || next === 'tools') setTab(next)
        }}
        items={[
          {
            id: 'details',
            label: 'Details',
            content: (
              <div className={styles.fields}>
                <TextField
                  label='Transport'
                  placeholder='Transport'
                  value={formatTransportLabel(server.transport)}
                  viewOnly
                />
                {server.url && (
                  <TextField label='URL' placeholder='URL' value={server.url} viewOnly />
                )}
                <TextField
                  label='Status'
                  placeholder='Status'
                  value={statusText(server)}
                  viewOnly
                />
                {server.managedConnectorId && (
                  <TextField
                    label='Managed by'
                    placeholder='Managed by'
                    value='Credential groups'
                    viewOnly
                  />
                )}
              </div>
            ),
          },
          {
            id: 'tools',
            label: 'Tools',
            content:
              !tools.length && toolsError ? (
                <FailureNotice
                  message={getErrorMessage(toolsError, 'Failed to load tools')}
                  retrying={probe.isFetching}
                  onRetry={() => void probe.refetch()}
                />
              ) : (
                <PageOverflow>
                  <Section label='Tools' size='default' empty='No tools yet'>
                    {tools.map((tool) => (
                      <ActivityRow
                        key={tool.name}
                        readOnly
                        leading={<Icon name='I126' />}
                        title={tool.name}
                        detail={tool.description}
                        textMetadata={issueFor(tool.name)}
                      />
                    ))}
                  </Section>
                </PageOverflow>
              ),
          },
        ]}
      />
      {editing && (
        <McpServerFormModal
          open
          onOpenChange={(open) => {
            if (!open) setEditing(false)
          }}
          mode='edit'
          initialData={buildEditInitialData(server)}
          onSubmit={async (config) => {
            await update.mutateAsync({
              workspaceId,
              serverId: server.id,
              updates: { ...config, enabled: server.enabled },
            })
          }}
          workspaceId={workspaceId}
          canChangeDestination={canAdmin}
        />
      )}
      <AlertDialog
        target={deleting ? server : null}
        onClose={() => setDeleting(false)}
        title={`Delete ${name}`}
        description='Its tools leave the workspace, and workflows using them stop working.'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async () => {
          await remove.mutateAsync({ workspaceId, serverId: server.id })
          onBack()
        }}
      />
    </>
  )
}

interface HostedMcpDetailsProps {
  workspaceId: string
  server: HostedMcpServerView
  backHref: string
  onBack: () => void
  /** Opens the server the workspace just added. */
  onConnected: (serverId: string) => void
}

/**
 * A hosted server the workspace has yet to add, in an added server's anatomy: Back, the server with
 * Connect on its right, then its Details. Connect fills in the Connect MCP dialog with its name and
 * address.
 */
export function HostedMcpDetails({
  workspaceId,
  server,
  backHref,
  onBack,
  onConnected,
}: HostedMcpDetailsProps) {
  const { canEdit } = useWorkspaceRole(workspaceId)
  const [connecting, setConnecting] = useState(false)
  return (
    <>
      <DirectoryBack
        href={backHref}
        onNavigate={(event) => {
          event.preventDefault()
          onBack()
        }}
      />
      <DirectorySubject
        leading={<BrandMark providerId={server.appId} />}
        title={server.name}
        detail={server.description}
        actions={
          <Button
            iconLeft='link'
            disabled={!canEdit}
            disabledReason='You need write access to this workspace to connect a server'
            onClick={() => setConnecting(true)}
          >
            Connect
          </Button>
        }
      />
      <Tabs
        label='MCP server details'
        current='details'
        onSelect={() => undefined}
        items={[
          {
            id: 'details',
            label: 'Details',
            content: (
              <div className={styles.fields}>
                {server.url && (
                  <TextField label='URL' placeholder='URL' value={server.url} viewOnly />
                )}
                <TextField label='Sign-in' placeholder='Sign-in' value={server.signIn} viewOnly />
              </div>
            ),
          },
        ]}
      />
      {connecting && (
        <ConnectMcp
          workspaceId={workspaceId}
          preset={server}
          onConnected={onConnected}
          onClose={() => setConnecting(false)}
        />
      )}
    </>
  )
}
