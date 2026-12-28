'use client'

import { EmptyLine } from '@sim/emcn'
import { DashboardPreview } from '@/components/dashboards/dashboard-preview'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { readableData } from '@/lib/api/client/errors'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useWorkspaceFilesRoom } from '@/app/workspace/[workspaceId]/files/hooks/use-workspace-files-room'
import { useWorkspaceDashboard } from '@/hooks/queries/dashboards'

interface DashboardResourceProps {
  workspaceId: string
  /** The page header title, when the dashboard is a whole page rather than a panel. */
  title?: string
}

/**
 * The workspace's single dashboard, or an empty state until Sim saves the first one.
 * Callers gate it with `DashboardFeatureGate`.
 */
export function DashboardResource({ workspaceId, title }: DashboardResourceProps) {
  useWorkspaceFilesRoom(workspaceId)
  const query = useWorkspaceDashboard(workspaceId)
  const data = readableData(query)
  const dashboard = data?.dashboard ?? null
  return (
    <Resource>
      {title && <Resource.Header title={title} />}
      {query.error && <QueryLoadError query={query} fallback="Couldn't load dashboard" />}
      {query.isPending ? (
        <LoadingStatus>Loading dashboard…</LoadingStatus>
      ) : !data ? null : dashboard && data.content !== null ? (
        <div className='min-h-0 flex-1 overflow-auto p-6'>
          <DashboardPreview
            workspaceId={workspaceId}
            dashboardId={dashboard.id}
            content={data.content}
          />
        </div>
      ) : (
        <EmptyLine inset='page'>No dashboard yet</EmptyLine>
      )}
    </Resource>
  )
}
