import { AuthLinkButton } from '@sim/auth-ui'
import type { Metadata } from 'next'
import {
  ACCESS_RESTRICTED_MESSAGE,
  DISPOSABLE_EMAIL_ERROR_CODE,
  DISPOSABLE_EMAIL_MESSAGE,
  EMAIL_UNCONFIRMED_MESSAGE,
  isAccessRestrictedRedirect,
  isEmailUnconfirmedRedirect,
  SSO_REQUIRED_ERROR_CODE,
  SSO_REQUIRED_MESSAGE,
} from '@/lib/auth/constants'
import { isEmailPasswordAuthEnabled } from '@/lib/core/config/env-flags'
import { hasEmailService } from '@/lib/messaging/email/mailer'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { DesktopHandoffShell } from '@/app/desktop/components/desktop-handoff-shell'

export const metadata: Metadata = {
  title: 'Sign-in couldn’t be completed',
  robots: { index: false },
}

export const dynamic = 'force-dynamic'

interface OAuthErrorPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * Landing page for OAuth flows that end in an error before the flow state can
 * be parsed — most commonly the user clicking "Cancel"/"Deny" at the
 * provider's consent screen (`?error=access_denied`). Better Auth redirects
 * such errors to `onAPIError.errorURL` (this page) BEFORE it can honor a
 * per-flow `errorCallbackURL`, so the desktop handoff's loopback is never
 * pinged. Without this page those errors 404'd (a dead-end); here the user
 * gets a clear message and a way back. Re-initiating the sign-in/connect from
 * the app supersedes the idle handoff, so no explicit hand-back is needed.
 */
const FRIENDLY: Record<string, string> = {
  access_denied: 'You declined the request, so nothing was connected.',
  oAuth_code_missing: 'The provider didn’t return a valid response. Try again.',
  /**
   * A closed `REGISTRATION_MODE` rejecting a first-time social sign-in. Better Auth
   * reports this as `signup disabled`, which it slugs into the `error` param.
   * Without a message here the visitor is told to "try again", which can never
   * succeed.
   */
  signup_disabled: 'Account creation is disabled. Ask your admin to create an account for you.',
  /**
   * The person's organization requires single sign-on, so a social sign-in is
   * refused. Retrying the same provider can never succeed — name the way in.
   */
  [SSO_REQUIRED_ERROR_CODE]: SSO_REQUIRED_MESSAGE,
  /**
   * Account creation refused for a disposable email domain. Better Auth 1.7 redirects with the
   * error's code; 1.6 redirects with its message, spaces joined by underscores.
   */
  [DISPOSABLE_EMAIL_ERROR_CODE]: DISPOSABLE_EMAIL_MESSAGE,
  [DISPOSABLE_EMAIL_MESSAGE.split(' ').join('_')]: DISPOSABLE_EMAIL_MESSAGE,
  /** The provider returned no email claim, so there is nothing to sign in as. */
  email_not_found: 'Your identity provider didn’t share your email address. Contact your admin.',
}

/**
 * A callback link that expired, was already used or lost its state. A browser that reloads one
 * (the back button, a restored tab) is usually signed in already, so the page
 * offers Open Sim, which leads to the app or to login.
 */
const INACTIVE_LINK_CODES = new Set(['state_mismatch', 'state_not_found'])

/**
 * Better Auth refuses to link an untrusted provider onto an existing account
 * (`accountLinking.trustedProviders`). Retrying reproduces it exactly, so the generic "try again"
 * strands the user — name the recovery path instead. Someone else may have opened the account, so
 * its owner may have no method of their own yet; a password reset gives them one.
 */
function accountNotLinkedMessage(): string {
  const canResetPassword = isEmailPasswordAuthEnabled && hasEmailService()
  return `An account already exists for this email address. Sign in with the method you signed up with. ${
    canResetPassword
      ? 'If you have none, choose Forgot password on the sign-in page to set a password.'
      : 'If you have none, contact your administrator.'
  }`
}

function messageForError(code: string | undefined): string {
  if (code === 'account_not_linked') return accountNotLinkedMessage()
  if (code && isAccessRestrictedRedirect(code)) return ACCESS_RESTRICTED_MESSAGE
  if (code && isEmailUnconfirmedRedirect(code)) return EMAIL_UNCONFIRMED_MESSAGE
  if (code && FRIENDLY[code]) return FRIENDLY[code]
  return 'Something went wrong. Try again.'
}

export default async function OAuthErrorPage({ searchParams }: OAuthErrorPageProps) {
  const params = await searchParams
  const code = typeof params.error === 'string' ? params.error : undefined
  const isInactiveLink = code !== undefined && INACTIVE_LINK_CODES.has(code)

  return (
    <DesktopHandoffShell
      title={isInactiveLink ? 'This link is no longer active' : 'Sign-in couldn’t be completed'}
      description={`${
        isInactiveLink ? 'It may have expired or already been used.' : messageForError(code)
      } If you started in the Sim desktop app, close this tab and return to it.`}
    >
      <AuthLinkButton variant='primary' href={APP_ENTRY_PATH}>
        Open Sim
      </AuthLinkButton>
    </DesktopHandoffShell>
  )
}
