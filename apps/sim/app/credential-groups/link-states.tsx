import type { ReactNode } from 'react'
import { AuthLinkButton as ChipLink } from '@sim/auth-ui'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { AuthHeader, AuthShell as LogoShell, SupportFooter } from '@/app/(auth)/components'
import { SourceCompletion } from '@/app/desktop/connect/source-completion'
import { SwitchAccount } from '@/app/desktop/connect/switch-account'

interface CredentialGroupPageShellProps {
  children: ReactNode
}

/** The logo-and-footer frame every public connect and enrollment page renders in. */
export function CredentialGroupPageShell({ children }: CredentialGroupPageShellProps) {
  return (
    <LogoShell footer={<SupportFooter />}>
      <div>{children}</div>
    </LogoShell>
  )
}

interface UnavailableInvitationProps {
  /** The enrollment token, when the page was opened from one, so a desktop handoff can finish. */
  token?: string
  title?: string
  rateLimited?: boolean
  /** The line under the title; `null` when the title says it all. */
  message?: string | null
  recoveryHref?: string
  recoveryLabel?: string
}

/** A terminal state with a title, one line of copy, and one way out. */
export function UnavailableInvitation({
  token,
  title,
  rateLimited = false,
  message,
  recoveryHref = APP_ENTRY_PATH,
  recoveryLabel = 'Open Sim',
}: UnavailableInvitationProps) {
  return (
    <CredentialGroupPageShell>
      {token && <SourceCompletion kind='enrollment' id={token} error='unavailable' />}
      <div className='au:my-auto au:py-16 au:text-center'>
        <AuthHeader
          title={title ?? (rateLimited ? 'Too many requests' : 'Invitation unavailable')}
          description={
            message === null
              ? undefined
              : (message ??
                (rateLimited
                  ? 'This link has been opened too many times. Wait a few minutes and try again.'
                  : 'Sign in with the account this invitation was sent to. If the link has expired, ask an organization admin for a new invitation.'))
          }
        />
        <div className='au:mt-6 au:flex au:justify-center'>
          <ChipLink href={recoveryHref}>{recoveryLabel}</ChipLink>
        </div>
      </div>
    </CredentialGroupPageShell>
  )
}

interface WrongAccountProps {
  token?: string
  description: string
  /** Where to come back to after signing in as someone else. */
  callbackUrl: string
}

/** The signed-in person is not the one this link is for; offers to switch accounts. */
export function WrongAccount({ token, description, callbackUrl }: WrongAccountProps) {
  return (
    <CredentialGroupPageShell>
      {token && <SourceCompletion kind='enrollment' id={token} error='unavailable' />}
      <div className='au:my-auto au:py-16 au:text-center'>
        <AuthHeader title='Wrong account' description={description} />
        <div className='au:mt-6 au:flex au:justify-center'>
          <SwitchAccount returnTo={callbackUrl} />
        </div>
      </div>
    </CredentialGroupPageShell>
  )
}
