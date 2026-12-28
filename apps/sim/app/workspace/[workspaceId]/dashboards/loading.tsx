import { LoadingStatus } from '@/components/ui'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'

export default function DashboardsLoading() {
  return (
    <Resource>
      <Resource.Header title='Dashboard' />
      <LoadingStatus>Loading dashboard…</LoadingStatus>
    </Resource>
  )
}
