'use client'

import { ChipLink } from '@sim/emcn'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { ResourceLoadError } from '@/components/resource-states'
import { isApiClientError } from '@/lib/api/client/errors'
import { ExtensionChat } from '@/app/extension/[workspaceId]/chat'
import ExtensionLoading from '@/app/extension/loading'
import { ExtensionNotice } from '@/app/extension/notice'
import { ExtensionSessionExpired } from '@/app/extension/providers'
import { ExtensionUnavailable } from '@/app/extension/unavailable'
import { ChatPlanModal } from '@/app/workspace/[workspaceId]/home/components/chat-plan-modal'
import { BlockVisibilityLoader } from '@/app/workspace/[workspaceId]/providers/block-visibility-loader'
import { CustomBlocksLoader } from '@/app/workspace/[workspaceId]/providers/custom-blocks-loader'
import { ProviderModelsLoader } from '@/app/workspace/[workspaceId]/providers/provider-models-loader'
import { SettingsLoader } from '@/app/workspace/[workspaceId]/providers/settings-loader'
import { WorkspaceHostProvider } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { WorkspacePermissionsProvider } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { WorkspaceScopeSync } from '@/app/workspace/[workspaceId]/providers/workspace-scope-sync'
import {
  useWorkspaceHostContextQuery,
  WORKSPACE_HOST_CONTEXT_STALE_TIME,
} from '@/hooks/queries/workspace-host'

interface ExtensionWorkspaceProps {
  workspaceId: string
}

export function ExtensionWorkspace({ workspaceId }: ExtensionWorkspaceProps) {
  const { data, isPending, isFetching, error, refetch } = useWorkspaceHostContextQuery(
    workspaceId,
    {
      refetchInterval: WORKSPACE_HOST_CONTEXT_STALE_TIME,
      refetchOnWindowFocus: true,
    }
  )
  if (isApiClientError(error) && error.status === 401) return <ExtensionSessionExpired />
  if (isPending) return <ExtensionLoading />
  const accessDenied = isApiClientError(error) && (error.status === 403 || error.status === 404)
  if (accessDenied) return <ExtensionUnavailable scope='workspace' onRetry={() => void refetch()} />
  const loadError = error && (
    <ResourceLoadError
      message="Couldn't load this workspace"
      onRetry={() => void refetch()}
      isRetrying={isFetching}
    />
  )
  if (!data) {
    return (
      <main className='flex h-dvh flex-col gap-3 bg-[var(--bg)] p-3'>
        {loadError}
        <ChipLink href='/extension' className='self-start'>
          Choose another workspace
        </ChipLink>
      </main>
    )
  }
  if (data.deployment?.chatEnabled === false)
    return <ExtensionNotice title="Chat isn't available" loadError={loadError} />
  return (
    <WorkspaceHostProvider workspaceId={workspaceId} initialContext={data}>
      <WorkspacePermissionsProvider workspaceId={workspaceId}>
        <SettingsLoader />
        <ProviderModelsLoader workspaceId={workspaceId} />
        <CustomBlocksLoader />
        <BlockVisibilityLoader workspaceId={workspaceId} />
        <WorkspaceScopeSync />
        <PermissionAccessBoundary
          configKey='hideCopilot'
          navigationAction={<ChipLink href='/extension'>Back to chat</ChipLink>}
        >
          <ExtensionChat
            workspaceId={workspaceId}
            workspaceName={data.workspace.name}
            loadError={loadError}
          />
        </PermissionAccessBoundary>
        <ChatPlanModal />
      </WorkspacePermissionsProvider>
    </WorkspaceHostProvider>
  )
}
