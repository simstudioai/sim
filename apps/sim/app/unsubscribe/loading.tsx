import { LoadingStatus } from '@/components/ui/loading-status'
import { InviteLayout } from '@/app/invite/components'

export default function UnsubscribeLoading() {
  return (
    <InviteLayout>
      <LoadingStatus>Loading email preferences…</LoadingStatus>
    </InviteLayout>
  )
}
