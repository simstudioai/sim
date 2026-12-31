import type { SessionPrincipal } from '@sim/auth/principal'
import { getSession } from '@/lib/auth'

/**
 * Who is opening a connect URL, as the page and its POST both need it before any use case runs:
 * signed in, with a verified email.
 */
type CredentialGroupConnectSession =
  | { kind: 'sign_in' }
  | { kind: 'verify_email'; email: string }
  | { kind: 'signed_in'; principal: SessionPrincipal; email: string }

export async function resolveCredentialGroupConnectSession(): Promise<CredentialGroupConnectSession> {
  const session = await getSession()
  if (!session?.user) return { kind: 'sign_in' }
  if (!session.user.emailVerified) return { kind: 'verify_email', email: session.user.email }
  return {
    kind: 'signed_in',
    principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
    email: session.user.email,
  }
}
