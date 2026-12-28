import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthShell } from '@/app/(auth)/components'

export function ResumeExecutionUnavailable() {
  return (
    <AuthShell>
      <AuthStatusContent title='Execution not found' description='It may have already completed.'>
        <AuthLinkButton variant='primary' href={APP_ENTRY_PATH}>
          Open Sim
        </AuthLinkButton>
      </AuthStatusContent>
    </AuthShell>
  )
}
