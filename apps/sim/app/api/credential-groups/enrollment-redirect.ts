import { NextResponse } from 'next/server'
import type { CredentialGroupOAuthFailure } from '@/lib/credential-groups/oauth-completion'

const NO_STORE_REDIRECT_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
} as const

export function createCredentialGroupEnrollmentRedirect(
  token: string,
  params: Record<string, string>
): NextResponse {
  const query = new URLSearchParams(params).toString()
  const location = `/credential-groups/enroll/${encodeURIComponent(token)}${query ? `?${query}` : ''}`
  return new NextResponse(null, {
    status: 307,
    headers: {
      Location: location,
      ...NO_STORE_REDIRECT_HEADERS,
    },
  })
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
  return new NextResponse(null, {
    status: 303,
    headers: {
      Location: `/credential-groups/complete${query.size ? `?${query}` : ''}`,
      ...NO_STORE_REDIRECT_HEADERS,
    },
  })
}
