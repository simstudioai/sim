import type { SessionPrincipal } from '@sim/auth/principal'
import { getSession } from '@/lib/auth'
import { checkCredentialGroupConnectUserRateLimit } from '@/lib/credential-groups/rate-limit'
import { isCredentialGroupEmailVerified } from '@/lib/credential-groups/verified-email'

/**
 * Who is opening a connect URL, as the page and its POST both need it before any use case runs:
 * signed in, with a verified email, and within their per-person budget.
 */
export type CredentialGroupConnectSession =
  | { kind: 'sign_in' }
  | { kind: 'verify_email' }
  /** Over the per-person budget. */
  | { kind: 'rate_limited' }
  /** The limiter could not be reached; refused, but not blamed on the person. */
  | { kind: 'try_again' }
  | { kind: 'signed_in'; principal: SessionPrincipal; email: string }

export async function resolveCredentialGroupConnectSession(): Promise<CredentialGroupConnectSession> {
  const session = await getSession()
  if (!session?.user) return { kind: 'sign_in' }
  if (!isCredentialGroupEmailVerified(session.user)) return { kind: 'verify_email' }
  const limit = await checkCredentialGroupConnectUserRateLimit(session.user.id)
  if (limit === 'limited') return { kind: 'rate_limited' }
  if (limit === 'unavailable') return { kind: 'try_again' }
  return {
    kind: 'signed_in',
    principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
    email: session.user.email,
  }
}
