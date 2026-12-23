import { LoadingStatus } from '@/components/ui/loading-status'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

export default function DashboardsLoading() {
  return (
    <Resource>
      <LoadingStatus>Loading dashboard…</LoadingStatus>
    </Resource>
  )
}
