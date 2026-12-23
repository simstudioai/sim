import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthShell } from '@/app/(auth)/components'

interface ChatErrorStateProps {
  error: string
}

export function ChatErrorState({ error }: ChatErrorStateProps) {
  return (
    <AuthShell>
      <AuthStatusContent title='Chat unavailable' description={error}>
        <AuthLinkButton variant='primary' href={APP_ENTRY_PATH}>
          Open Sim
        </AuthLinkButton>
      </AuthStatusContent>
    </AuthShell>
  )
}
