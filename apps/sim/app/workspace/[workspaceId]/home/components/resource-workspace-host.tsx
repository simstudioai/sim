'use client'

import type { ReactNode } from 'react'
import { Spinner } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import { LoadingStatus } from '@/components/ui/loading-status'
import { BlockVisibilityLoader } from '@/app/workspace/[workspaceId]/providers/block-visibility-loader'
import { CustomBlocksLoader } from '@/app/workspace/[workspaceId]/providers/custom-blocks-loader'
import { ProviderModelsLoader } from '@/app/workspace/[workspaceId]/providers/provider-models-loader'
import { SettingsLoader } from '@/app/workspace/[workspaceId]/providers/settings-loader'
import {
  useOptionalWorkspaceHostContext,
  WorkspaceHostProvider,
} from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { WorkspacePermissionsProvider } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { WorkflowScopeSync } from '@/app/workspace/[workspaceId]/providers/workspace-scope-sync'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'

interface ResourceWorkspaceHostProps {
  workspaceId: string
  organizationId?: string
  workflowId?: string
  isFileViewer?: boolean
  inline?: boolean
  children: ReactNode
}

const UNAVAILABLE_MESSAGE = 'This resource is unavailable or you no longer have access'

/** The one notice for a resource this viewer cannot open, on the panel's content edge. */
export function ResourceUnavailable() {
  return (
    <div role='status'>
      <EmptyState title={UNAVAILABLE_MESSAGE} />
    </div>
  )
}

/** Loads the selected resource's real host; organization chat never supplies a default workspace. */
export function ResourceWorkspaceHost(props: ResourceWorkspaceHostProps) {
  const current = useOptionalWorkspaceHostContext()
  if (
    current?.workspace.id === props.workspaceId &&
    (!props.organizationId || current.hostOrganizationId === props.organizationId)
  )
    return props.children
  return <LoadedResourceWorkspaceHost {...props} />
}

function LoadedResourceWorkspaceHost({
  workspaceId,
  organizationId,
  workflowId,
  isFileViewer,
  inline,
  children,
}: ResourceWorkspaceHostProps) {
  const { data, isPending, error } = useWorkspaceHostContextQuery(workspaceId)
  const unavailable =
    error ||
    !data ||
    data.workspace.id !== workspaceId ||
    (organizationId && data.hostOrganizationId !== organizationId)
  if (isPending)
    return inline ? (
      <span role='status' className='inline-flex'>
        <Spinner />
        <span className='sr-only'>Loading resource…</span>
      </span>
    ) : (
      <div className='flex h-full'>
        <LoadingStatus>Loading resource…</LoadingStatus>
      </div>
    )
  if (unavailable || !data)
    return inline ? (
      <span role='status' className='text-sm text-[var(--text-muted)]'>
        {UNAVAILABLE_MESSAGE}
      </span>
    ) : (
      <ResourceUnavailable />
    )
  return (
    <WorkspaceHostProvider workspaceId={workspaceId} initialContext={data}>
      <WorkspacePermissionsProvider
        workspaceId={workspaceId}
        workflowId={workflowId}
        isFileViewer={isFileViewer}
      >
        {workflowId ? (
          <WorkflowScopeSync workspaceId={workspaceId}>
            <SettingsLoader />
            <ProviderModelsLoader workspaceId={workspaceId} />
            <CustomBlocksLoader workspaceId={workspaceId} />
            <BlockVisibilityLoader workspaceId={workspaceId} />
            {children}
          </WorkflowScopeSync>
        ) : (
          children
        )}
      </WorkspacePermissionsProvider>
    </WorkspaceHostProvider>
  )
}
