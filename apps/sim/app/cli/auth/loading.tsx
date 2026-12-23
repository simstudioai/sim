import { LoadingStatus } from '@/components/ui/loading-status'
import { AuthShell } from '@/app/(auth)/components'

export default function CliAuthRouteLoading() {
  return (
    <AuthShell>
      <LoadingStatus>Loading…</LoadingStatus>
    </AuthShell>
  )
}
