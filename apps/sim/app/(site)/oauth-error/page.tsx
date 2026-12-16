import type { Metadata } from 'next'
import {
  ACCESS_RESTRICTED_MESSAGE,
  DISPOSABLE_EMAIL_ERROR_CODE,
  DISPOSABLE_EMAIL_MESSAGE,
  isAccessRestrictedRedirect,
  SSO_REQUIRED_ERROR_CODE,
  SSO_REQUIRED_MESSAGE,
} from '@/lib/auth/constants'
import { DesktopHandoffShell } from '@/app/(site)/desktop/components/desktop-handoff-shell'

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
   * Better Auth refuses to link an untrusted provider onto an existing account
   * (`accountLinking.trustedProviders`). Retrying reproduces it exactly, so the
   * generic "try again" strands the user — name the recovery path instead.
   */
  account_not_linked:
    'An account already exists for this email address. Sign in with the method you signed up with.',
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

function messageForError(code: string | undefined): string {
  if (code && isAccessRestrictedRedirect(code)) return ACCESS_RESTRICTED_MESSAGE
  if (code && FRIENDLY[code]) return FRIENDLY[code]
  return 'Something went wrong. Try again.'
}

export default async function OAuthErrorPage({ searchParams }: OAuthErrorPageProps) {
  const params = await searchParams
  const code = typeof params.error === 'string' ? params.error : undefined

  return (
    <DesktopHandoffShell
      title='Sign-in couldn’t be completed'
      description={`${messageForError(code)} You can close this tab and return to Sim.`}
    />
  )
}
