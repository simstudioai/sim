'use client'

import type { ReactNode } from 'react'
import { Spinner } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import { LoadingStatus } from '@/components/ui'
import type { WorkspaceHostContext } from '@/lib/api/contracts/workspaces'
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
  /** What the resource is, in lower case, for the no-access line ("table"). */
  noun?: string
  children: ReactNode
}

function unavailableMessage(noun = 'resource') {
  return `No access to this ${noun}`
}

interface ResourceUnavailableProps {
  /** What the resource is, in lower case ("table"). */
  noun?: string
}

interface InlineResourceUnavailableProps extends ResourceUnavailableProps {
  /** Why it can't be opened, when it's not a matter of access. */
  children?: ReactNode
}

/** A muted line in the flow of a message, for a reference this viewer cannot open. */
export function InlineResourceUnavailable({ noun, children }: InlineResourceUnavailableProps) {
  return (
    <span role='status' className='text-sm text-[var(--text-muted)]'>
      {children ?? unavailableMessage(noun)}
    </span>
  )
}

/** The one notice for a resource this viewer cannot open, on the panel's page edge. */
export function ResourceUnavailable({ noun }: ResourceUnavailableProps) {
  return (
    <div role='status'>
      <EmptyState title={unavailableMessage(noun)} inset='page' />
    </div>
  )
}

/**
 * The host context the viewer can open the resource in: the read succeeded for this workspace
 * and, in an organization chat, the workspace belongs to that organization. A failed refetch keeps
 * its old data, so the error check is what turns a revoked host away.
 */
export function reachableHost(
  query: { data?: WorkspaceHostContext; error: unknown },
  workspaceId: string,
  organizationId?: string
): WorkspaceHostContext | null {
  const { data, error } = query
  return !error &&
    data?.workspace.id === workspaceId &&
    (!organizationId || data.hostOrganizationId === organizationId)
    ? data
    : null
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
  noun,
  children,
}: ResourceWorkspaceHostProps) {
  const hostQuery = useWorkspaceHostContextQuery(workspaceId)
  const { isPending } = hostQuery
  const host = reachableHost(hostQuery, workspaceId, organizationId)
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
  if (!host)
    return inline ? <InlineResourceUnavailable noun={noun} /> : <ResourceUnavailable noun={noun} />
  return (
    <WorkspaceHostProvider workspaceId={workspaceId} initialContext={host}>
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
