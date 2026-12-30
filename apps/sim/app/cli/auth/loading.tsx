import { LoadingStatus } from '@/components/ui'
import { AuthShell } from '@/app/(auth)/components'

export default function CliAuthRouteLoading() {
  return (
    <AuthShell>
      <LoadingStatus>Loading…</LoadingStatus>
    </AuthShell>
  )
}
