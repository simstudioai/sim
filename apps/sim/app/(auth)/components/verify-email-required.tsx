import { AuthIdentity, AuthLinkButton, AuthStatusContent } from '@sim/auth-ui'
import type { EmailVerificationStep } from '@/lib/auth/email-verification-route'
import { buildVerifyEmailPath } from '@/app/(auth)/auth-redirect'
import { AuthShell } from '@/app/(auth)/components/auth-shell'
import { SwitchAccount } from '@/app/desktop/connect/switch-account'

interface VerifyEmailRequiredProps extends EmailVerificationStep {
  /** The page to come back to once the email is verified. */
  returnTo: string
}

/** Asks a signed-in visitor to verify their email before the page they opened lets them in. */
export function VerifyEmailRequired({ email, route, returnTo }: VerifyEmailRequiredProps) {
  return (
    <AuthShell>
      {route.kind === 'code' ? (
        <AuthStatusContent
          title='Verify your email'
          description='Whoever shared this link requires a verified email address.'
          detail={
            <AuthIdentity
              email={email}
              action={<SwitchAccount returnTo={returnTo} variant='ghost' />}
            />
          }
        >
          <AuthLinkButton href={buildVerifyEmailPath(returnTo)} variant='primary' fullWidth>
            Verify email
          </AuthLinkButton>
        </AuthStatusContent>
      ) : (
        <AuthStatusContent
          title='Verify your email'
          description={`Sign in again with ${route.providers} to verify ${email}. If you can’t, ask whoever shared this link for help.`}
        >
          <SwitchAccount returnTo={returnTo} label='Sign in again' />
        </AuthStatusContent>
      )}
    </AuthShell>
  )
}
