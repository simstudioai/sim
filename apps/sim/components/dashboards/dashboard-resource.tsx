'use client'

import { EmptyLine } from '@sim/emcn'
import { DashboardFeatureGate } from '@/components/dashboards/dashboard-feature-gate'
import { DashboardPreview } from '@/components/dashboards/dashboard-preview'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useWorkspaceFilesRoom } from '@/app/workspace/[workspaceId]/files/hooks/use-workspace-files-room'
import { useWorkspaceDashboard } from '@/hooks/queries/dashboards'

interface DashboardResourceProps {
  workspaceId: string
}

/** The workspace's single dashboard, or an empty state until Sim saves the first one. */
export function DashboardResource(props: DashboardResourceProps) {
  return (
    <DashboardFeatureGate>
      <EnabledDashboardResource {...props} />
    </DashboardFeatureGate>
  )
}

function EnabledDashboardResource({ workspaceId }: DashboardResourceProps) {
  useWorkspaceFilesRoom(workspaceId)
  const query = useWorkspaceDashboard(workspaceId)
  const data = isBlockingQueryError(query) ? undefined : query.data
  const dashboard = data?.dashboard ?? null
  return (
    <Resource>
      {query.error && (
        <ResourceLoadError
          message={getUserFacingErrorMessage(query.error, "Couldn't load dashboard")}
          isRetrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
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
