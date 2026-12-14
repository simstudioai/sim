import { AuthHeader } from '@/app/(auth)/components'
import type { CliAuthDoneStatus } from '@/app/(site)/cli/auth/done/search-params'

interface CliAuthDoneViewProps {
  status: CliAuthDoneStatus
}

export function CliAuthDoneView({ status }: CliAuthDoneViewProps) {
  return (
    <AuthHeader
      title={status === 'cancelled' ? 'Sign-in cancelled' : 'Approved'}
      description={
        status === 'cancelled'
          ? 'You can close this tab and return to your terminal.'
          : 'You can close this tab while your terminal finishes.'
      }
    />
  )
}
