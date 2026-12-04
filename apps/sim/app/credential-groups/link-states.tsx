import type { ReactNode } from 'react'
import { AuthButton as Chip, AuthLinkButton as ChipLink, cn } from '@sim/auth-ui'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { buildVerifyEmailPath } from '@/app/(auth)/auth-redirect'
import { AuthHeader, AuthShell as LogoShell, SupportFooter } from '@/app/(auth)/components'
import { getOAuthProviderStatus } from '@/app/(auth)/components/oauth-provider-checker'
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

interface CredentialGroupLinkActionsProps {
  /** Where "Return to Slack" goes; omitted when the person did not come from Slack. */
  slackHref?: string
  /** Makes "Return to Slack" the primary action, for a page with nothing left to do. */
  slackPrimary?: boolean
  /** The account is connected: "Return to Slack" is primary and the tab may be closed. */
  connected?: boolean
  align?: 'center' | 'end'
  className?: string
  children?: ReactNode
}

/**
 * The action row of a connect page. "Return to Slack" opens the Slack app, which does nothing
 * for someone using Slack in a browser, so once the account is connected it comes with "You can
 * close this tab."
 */
export function CredentialGroupLinkActions({
  slackHref,
  slackPrimary = false,
  connected = false,
  align = 'center',
  className,
  children,
}: CredentialGroupLinkActionsProps) {
  return (
    <div
      className={cn(
        'au:flex au:flex-col au:gap-3',
        align === 'center' ? 'au:items-center' : 'au:items-end',
        className
      )}
    >
      <div className='au:flex au:gap-2'>
        {slackHref && (
          <ChipLink href={slackHref} variant={slackPrimary || connected ? 'primary' : undefined}>
            Return to Slack
          </ChipLink>
        )}
        {children}
      </div>
      {slackHref && connected && (
        <p className='au:text-[var(--auth-secondary)] au:text-caption'>You can close this tab.</p>
      )}
    </div>
  )
}

interface UnavailableInvitationProps {
  /** The enrollment token, when the page was opened from one, so a desktop handoff can finish. */
  token?: string
  title?: string
  rateLimited?: boolean
  /** The line under the title; `null` when the title says it all. */
  message?: string | null
  /** A way forward (Try again, Verify email), shown as the primary action. */
  recovery?: { href: string; label: string }
  /** Return to Slack: secondary to a recovery, else the way out in place of Open Sim. */
  slackHref?: string
}

/** A state with a title, one line of copy, and a way forward or out. */
export function UnavailableInvitation({
  token,
  title,
  rateLimited = false,
  message,
  recovery,
  slackHref,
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
        <CredentialGroupLinkActions
          slackHref={slackHref}
          slackPrimary={!recovery}
          className='au:mt-6'
        >
          {recovery ? (
            <ChipLink href={recovery.href} variant='primary'>
              {recovery.label}
            </ChipLink>
          ) : (
            !slackHref && <ChipLink href={APP_ENTRY_PATH}>Open Sim</ChipLink>
          )}
        </CredentialGroupLinkActions>
      </div>
    </CredentialGroupPageShell>
  )
}

interface SwitchAccountStateProps {
  token?: string
  title: string
  description: string
  /** Where to come back to after signing in as someone else. */
  callbackUrl: string
  slackHref?: string
}

function SwitchAccountState({
  token,
  title,
  description,
  callbackUrl,
  slackHref,
}: SwitchAccountStateProps) {
  return (
    <CredentialGroupPageShell>
      {token && <SourceCompletion kind='enrollment' id={token} error='unavailable' />}
      <div className='au:my-auto au:py-16 au:text-center'>
        <AuthHeader title={title} description={description} />
        <CredentialGroupLinkActions slackHref={slackHref} className='au:mt-6'>
          <SwitchAccount returnTo={callbackUrl} />
        </CredentialGroupLinkActions>
      </div>
    </CredentialGroupPageShell>
  )
}

interface WrongAccountProps {
  token?: string
  description: string
  /** Where to come back to after signing in as someone else. */
  callbackUrl: string
  slackHref?: string
}

/** The signed-in person is not the one this link is for; offers to switch accounts. */
export function WrongAccount(props: WrongAccountProps) {
  return <SwitchAccountState title='Wrong account' {...props} />
}

interface DifferentEmailProps {
  viewerEmail: string
  callbackUrl: string
  slackHref?: string
}

/**
 * The link was made for someone else's email. The intended address is never shown: anyone
 * holding the link could otherwise read it.
 */
export function DifferentEmail({ viewerEmail, callbackUrl, slackHref }: DifferentEmailProps) {
  return (
    <SwitchAccountState
      title='Different email'
      description={`This link was sent to a different email address. You’re signed in as ${viewerEmail}. Sign in or create an account with the email it was sent to.`}
      callbackUrl={callbackUrl}
      slackHref={slackHref}
    />
  )
}

interface NotInvitedProps {
  integration: string
  organizationName: string
  viewerEmail: string
  callbackUrl: string
  slackHref?: string
}

/** The signed-in person was never asked to connect; they may be signed in as someone else. */
export function NotInvited({
  integration,
  organizationName,
  viewerEmail,
  callbackUrl,
  slackHref,
}: NotInvitedProps) {
  return (
    <SwitchAccountState
      title='No connection requested'
      description={`You’re signed in as ${viewerEmail}. You haven’t been asked to connect ${integration}. Ask an admin of ${organizationName} for a request.`}
      callbackUrl={callbackUrl}
      slackHref={slackHref}
    />
  )
}

interface RequestExpiredProps {
  organizationName: string
  slackHref?: string
}

/** A request nobody accepted in time; only an admin or the workflow asking again renews it. */
export function RequestExpired({ organizationName, slackHref }: RequestExpiredProps) {
  return (
    <UnavailableInvitation
      title='Request expired'
      message={`Ask an admin of ${organizationName} for a new one, or ask again where you got this link.`}
      slackHref={slackHref}
    />
  )
}

interface ConnectionRevokedProps {
  token?: string
  /** Empty when the organization is unknown. */
  organizationName: string
  slackHref?: string
}

/** An admin revoked the person; only an admin can ask them again. */
export function ConnectionRevoked({ token, organizationName, slackHref }: ConnectionRevokedProps) {
  return (
    <UnavailableInvitation
      token={token}
      title='Connection no longer needed'
      message={`Ask an admin of ${organizationName || 'your organization'} if you still need to connect.`}
      slackHref={slackHref}
    />
  )
}

/**
 * How a signed-in person can verify their email here: with a code, by signing in again through
 * a provider that vouches for the address (Google or GitHub, which may link to an existing
 * account), or not at all. Microsoft is left out: it links only when Entra asserts the domain.
 */
type EmailVerificationRoute =
  | { kind: 'code' }
  | { kind: 'sign_in'; providers: string[] }
  | { kind: 'none' }

/** Resolves on the server which {@link EmailVerificationRoute} this deployment offers. */
export async function resolveEmailVerificationRoute(): Promise<EmailVerificationRoute> {
  if (isEmailVerificationEffectivelyEnabled()) return { kind: 'code' }
  const { googleAvailable, githubAvailable } = await getOAuthProviderStatus()
  const providers = [googleAvailable && 'Google', githubAvailable && 'GitHub'].filter(
    (provider): provider is string => typeof provider === 'string'
  )
  return providers.length > 0 ? { kind: 'sign_in', providers } : { kind: 'none' }
}

interface VerifyEmailProps {
  token?: string
  /** The page to come back to once the email is verified. */
  callbackUrl: string
  verification: EmailVerificationRoute
  slackHref?: string
}

/**
 * The signed-in person's email is unverified, so they cannot claim a request made for that
 * address. Where no code can be sent, only signing in through a provider that vouches for the
 * address can verify it; with none configured, nothing on this deployment can.
 */
export function VerifyEmail({ token, callbackUrl, verification, slackHref }: VerifyEmailProps) {
  switch (verification.kind) {
    case 'sign_in':
      return (
        <SwitchAccountState
          token={token}
          title='Verify your email'
          description={`Sign in with ${verification.providers.join(' or ')} to confirm your email address.`}
          callbackUrl={callbackUrl}
          slackHref={slackHref}
        />
      )
    case 'none':
      return (
        <UnavailableInvitation
          token={token}
          title='Email not verified'
          message='Your email address can’t be confirmed here. Ask an admin of your organization for help.'
          slackHref={slackHref}
        />
      )
    case 'code':
      return (
        <UnavailableInvitation
          token={token}
          title='Verify your email'
          message='Verify your Sim email address before connecting your account.'
          recovery={{ href: buildVerifyEmailPath(callbackUrl), label: 'Verify email' }}
          slackHref={slackHref}
        />
      )
  }
}

interface AlreadyConnectedProps {
  integration: string
  organizationName: string
  slackHref?: string
}

/** The person's account for this integration is already connected; nothing is asked of them. */
export function AlreadyConnected({
  integration,
  organizationName,
  slackHref,
}: AlreadyConnectedProps) {
  return (
    <CredentialGroupPageShell>
      <div className='au:my-auto au:py-16 au:text-center'>
        <AuthHeader
          title={`${integration} already connected`}
          description={`Your account is connected for ${organizationName}.${slackHref ? '' : ' You can close this tab.'}`}
        />
        {slackHref && (
          <CredentialGroupLinkActions slackHref={slackHref} connected className='au:mt-6' />
        )}
      </div>
    </CredentialGroupPageShell>
  )
}

interface ConnectConfirmProps {
  integration: string
  organizationName: string
  /** The person's account stopped working and must be connected again. */
  reconnect?: boolean
  /** The same-origin POST that starts the connection; the page itself never writes. */
  action: string
  slackHref?: string
}

/**
 * One button that starts the connection. A POST rather than a link, so unfurlers and
 * prefetchers, which only follow GETs, never enroll anyone or mint a link.
 */
export function ConnectConfirm({
  integration,
  organizationName,
  reconnect = false,
  action,
  slackHref,
}: ConnectConfirmProps) {
  const verb = reconnect ? 'Reconnect' : 'Connect'
  return (
    <CredentialGroupPageShell>
      <AuthHeader
        title={`${verb} your ${integration} account`}
        description={`For ${organizationName}`}
      />
      <form action={action} method='post' className='au:mt-[var(--auth-group-gap)]'>
        <CredentialGroupLinkActions slackHref={slackHref}>
          <Chip type='submit' variant='primary'>
            {verb} {integration}
          </Chip>
        </CredentialGroupLinkActions>
      </form>
    </CredentialGroupPageShell>
  )
}

interface ChooseConnectOptionProps {
  integration: string
  organizationName: string
  options: Array<{ id: string; label: string; href: string }>
  slackHref?: string
}

/** The organization collects more than one account for the integration; the person picks one. */
export function ChooseConnectOption({
  integration,
  organizationName,
  options,
  slackHref,
}: ChooseConnectOptionProps) {
  return (
    <CredentialGroupPageShell>
      <AuthHeader
        title={`Connect your ${integration} account`}
        description={`${organizationName} collects more than one ${integration} account. Choose which to connect.`}
      />
      <div className='au:mt-[var(--auth-group-gap)] au:flex au:flex-col au:gap-2'>
        {options.map((option) => (
          <ChipLink key={option.id} href={option.href}>
            {option.label}
          </ChipLink>
        ))}
      </div>
      {slackHref && (
        <CredentialGroupLinkActions
          slackHref={slackHref}
          className='au:mt-[var(--auth-group-gap)]'
        />
      )}
    </CredentialGroupPageShell>
  )
}
