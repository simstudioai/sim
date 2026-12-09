import { NextResponse } from 'next/server'
import type { ConnectReturnDestination } from '@/lib/credential-groups/connect-return'
import type { CredentialGroupOAuthFailure } from '@/lib/credential-groups/oauth-completion'

/**
 * A redirect that is never cached and sends no referrer, so an enrollment token or an OAuth
 * authorization URL in either location never leaks onward.
 */
export function createNoStoreRedirect(location: string, status: 303 | 307 = 307): NextResponse {
  return new NextResponse(null, {
    status,
    headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
}

/** Why an enrollment OAuth or MCP start sent the person back to the enrollment page. */
export type CredentialGroupEnrollmentStartRefusal = CredentialGroupOAuthFailure | 'other_option'

export function createCredentialGroupEnrollmentRedirect(
  token: string,
  params: Record<string, string>
): NextResponse {
  const query = new URLSearchParams(params).toString()
  return createNoStoreRedirect(
    `/credential-groups/enroll/${encodeURIComponent(token)}${query ? `?${query}` : ''}`
  )
}

interface CredentialGroupCompletionRedirectOptions {
  oauth?: CredentialGroupOAuthFailure
  completionId?: string
  /** Set when the connection started from the organization's Integrations page. */
  organizationId?: string
  returnTo?: ConnectReturnDestination
}

/** Sends the person to the completion page. */
export function createCredentialGroupCompletionRedirect({
  oauth,
  completionId,
  organizationId,
  returnTo,
}: CredentialGroupCompletionRedirectOptions = {}): NextResponse {
  const query = new URLSearchParams()
  if (oauth) query.set('oauth', oauth)
  if (completionId) query.set('completionId', completionId)
  if (organizationId) query.set('organizationId', organizationId)
  if (returnTo) query.set('return', returnTo)
  return createNoStoreRedirect(`/credential-groups/complete${query.size ? `?${query}` : ''}`, 303)
}
