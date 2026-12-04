import { getBaseUrl } from '@/lib/core/utils/urls'
import type { ConnectReturnDestination } from '@/lib/credential-groups/connect-return'
import type { CredentialGroupLinkOAuthOrigin } from '@/lib/credential-groups/oauth-intent'

/** Why the Connect button's start route sent the person back to the connect page. */
export type CredentialGroupConnectError = 'unavailable' | 'rate_limited' | 'try_again'

interface CredentialGroupConnectQueryInput {
  provider?: string
  optionId?: string
  returnTo?: ConnectReturnDestination
  /** The `for` request handle of a link built for one person's email. */
  requestHandle?: string
  error?: CredentialGroupConnectError
}

interface CredentialGroupConnectPathInput extends CredentialGroupConnectQueryInput {
  publicId: string
}

function connectQuery({
  provider,
  optionId,
  returnTo,
  requestHandle,
  error,
}: CredentialGroupConnectQueryInput): URLSearchParams {
  const query = new URLSearchParams()
  if (provider) query.set('provider', provider)
  if (optionId) query.set('optionId', optionId)
  if (requestHandle) query.set('for', requestHandle)
  if (returnTo) query.set('return', returnTo)
  if (error) query.set('error', error)
  return query
}

/**
 * The connect page's path and query, relative to the app origin. A path without a provider only
 * ever carries an `error`, for a request too malformed to name one.
 */
export function buildCredentialGroupConnectPath({
  publicId,
  ...query
}: CredentialGroupConnectPathInput): string {
  return `/credential-groups/${encodeURIComponent(publicId)}/connect?${connectQuery(query)}`
}

/** The start route the connect page's Connect button POSTs to, carrying the page's own query. */
export function buildCredentialGroupConnectStartPath({
  publicId,
  ...query
}: Omit<CredentialGroupConnectPathInput, 'error'> & { provider: string }): string {
  return `/api/credential-groups/connect/${encodeURIComponent(publicId)}?${connectQuery(query)}`
}

/**
 * The stable, secret-free link a person opens to connect one integration for a Credential Group.
 * Safe to show anywhere: the page it opens verifies who is signed in before minting anything.
 */
export function buildCredentialGroupConnectUrl(
  input: Omit<CredentialGroupConnectPathInput, 'optionId' | 'error'> & { provider: string }
): string {
  return `${getBaseUrl()}${buildCredentialGroupConnectPath(input)}`
}

interface CredentialGroupOAuthStartTarget {
  invitationToken: string
  optionId: string
  origin: CredentialGroupLinkOAuthOrigin
  returnTo?: ConnectReturnDestination
}

/**
 * The enrollment OAuth start for one option, through an enrollment link's token. A started
 * connection goes here with the focused link just minted for it, so the person lands at the
 * provider without another click.
 */
export function buildCredentialGroupOAuthStartPath(
  target: CredentialGroupOAuthStartTarget
): string {
  const query = new URLSearchParams({ origin: target.origin })
  if (target.returnTo) query.set('return', target.returnTo)
  return `/api/credential-groups/enroll/${encodeURIComponent(target.invitationToken)}/oauth/${encodeURIComponent(target.optionId)}?${query}`
}

/** {@link buildCredentialGroupOAuthStartPath} on the app origin, for a page outside the flow. */
export function buildCredentialGroupOAuthStartUrl(target: CredentialGroupOAuthStartTarget): string {
  return `${getBaseUrl()}${buildCredentialGroupOAuthStartPath(target)}`
}

/** The managed MCP enrollment start for one server, which owns personal OAuth and PKCE. */
export function buildCredentialGroupMcpOAuthStartUrl(target: {
  invitationToken: string
  mcpServerId: string
}): string {
  return `${getBaseUrl()}/api/credential-groups/enroll/${encodeURIComponent(target.invitationToken)}/mcp/${encodeURIComponent(target.mcpServerId)}`
}
