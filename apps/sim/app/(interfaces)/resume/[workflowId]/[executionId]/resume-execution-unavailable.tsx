import { AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import { AuthShell } from '@/app/(auth)/components'

export function ResumeExecutionUnavailable() {
  return (
    <AuthShell>
      <AuthStatusContent title='Execution not found' description='It may have already completed.'>
        <AuthLinkButton variant='primary' href='/'>
          Return home
        </AuthLinkButton>
      </AuthStatusContent>
    </AuthShell>
  )
}
