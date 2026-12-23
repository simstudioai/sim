import { LoadingStatus } from '@/components/ui/loading-status'
import { InviteLayout } from '@/app/invite/components'

export default function InviteLoading() {
  return (
    <InviteLayout>
      <LoadingStatus>Loading invitation…</LoadingStatus>
    </InviteLayout>
  )
}
