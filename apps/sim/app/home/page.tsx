import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { canVerifyEmailWithCode } from '@/lib/auth/email-verification-route'
import { WORKSPACES_PATH } from '@/lib/navigation/paths'
import { resolveAppEntryPath } from '@/lib/navigation/resolve-app-entry'
import { buildVerifyEmailPath } from '@/app/(auth)/auth-redirect'

/** How recently a session must have started for arriving here to count as having just signed in. */
const JUST_SIGNED_IN_MS = 2 * 60 * 1000

/**
 * The signed-in app's front door. Nothing renders here: the viewer is forwarded to
 * their organization's home, or to their workspaces when they belong to none. Every
 * default post-auth destination points at this route, so where a viewer lands is
 * decided once, on the server, with their membership in hand.
 */
export default async function AppEntryPage() {
  const session = await getSession()

  /**
   * A missing session here is never a signed-out visitor: the proxy treats `/home`
   * as an app surface and sends cookie-less requests to `/login` before this
   * renders, and auth-disabled deployments always resolve an anonymous session. So
   * this branch means the cookie is present but its session is gone — and
   * redirecting to `/login` would be bounced straight back by the proxy, which
   * reads cookie presence rather than validity, looping until the browser gives up.
   * Hand off to the workspace loader instead: it is the app's one identity-recovery
   * surface, and it clears the stale cookies through `recoverFromStaleSession`
   * before navigating to `/login`.
   */
  if (!session?.user) {
    redirect(WORKSPACES_PATH)
  }

  const destination = await resolveAppEntryPath(session)
  /** Better Auth's inferred session type omits plugin fields; read them untyped. */
  const current: Record<string, unknown> = session.session
  /**
   * Someone who just signed in with an unverified email is offered a code first, and may skip it.
   * A code entered from their own session keeps everything the account has.
   */
  if (
    !session.user.emailVerified &&
    !current.impersonatedBy &&
    Date.now() - new Date(session.session.createdAt).getTime() < JUST_SIGNED_IN_MS &&
    canVerifyEmailWithCode()
  ) {
    redirect(buildVerifyEmailPath(destination, { skippable: true }))
  }
  redirect(destination)
}
