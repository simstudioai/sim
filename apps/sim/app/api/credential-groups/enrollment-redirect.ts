import { NextResponse } from 'next/server'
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
  /** The opaque ID of a Slack return destination the server stored for the person. */
  completionReturnId?: string
}

/**
 * Sends the person to the completion page. A Slack return travels only as `completionReturnId`,
 * the opaque ID of a destination the server stored for them, never as a URL in the query.
 */
export function createCredentialGroupCompletionRedirect({
  oauth,
  completionId,
  organizationId,
  completionReturnId,
}: CredentialGroupCompletionRedirectOptions = {}): NextResponse {
  const query = new URLSearchParams()
  if (oauth) query.set('oauth', oauth)
  if (completionId) query.set('completionId', completionId)
  if (organizationId) query.set('organizationId', organizationId)
  if (completionReturnId) query.set('returnId', completionReturnId)
  return createNoStoreRedirect(`/credential-groups/complete${query.size ? `?${query}` : ''}`, 303)
}
