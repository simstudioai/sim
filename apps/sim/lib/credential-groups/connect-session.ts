import type { SessionPrincipal } from '@sim/auth/principal'
import { getSession } from '@/lib/auth'
import { isCredentialGroupEmailVerified } from '@/lib/credential-groups/verified-email'

/**
 * Who is opening a connect URL, as the page and its POST both need it before any use case runs:
 * signed in, with a verified email.
 */
export type CredentialGroupConnectSession =
  | { kind: 'sign_in' }
  | { kind: 'verify_email' }
  | { kind: 'signed_in'; principal: SessionPrincipal; email: string }

export async function resolveCredentialGroupConnectSession(): Promise<CredentialGroupConnectSession> {
  const session = await getSession()
  if (!session?.user) return { kind: 'sign_in' }
  if (!isCredentialGroupEmailVerified(session.user)) return { kind: 'verify_email' }
  return {
    kind: 'signed_in',
    principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
    email: session.user.email,
  }
}
