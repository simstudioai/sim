import { getBaseUrl } from '@/lib/core/utils/urls'
import type { ConnectReturnDestination } from '@/lib/credential-groups/connect-return'

interface CredentialGroupConnectPathInput {
  publicId: string
  provider: string
  optionId?: string
  returnTo?: ConnectReturnDestination
  /** The `for` request handle of a link built for one person's email. */
  requestHandle?: string
}

/** The connect page's path and query, relative to the app origin. */
export function buildCredentialGroupConnectPath({
  publicId,
  provider,
  optionId,
  returnTo,
  requestHandle,
}: CredentialGroupConnectPathInput): string {
  const query = new URLSearchParams({ provider })
  if (optionId) query.set('optionId', optionId)
  if (requestHandle) query.set('for', requestHandle)
  if (returnTo) query.set('return', returnTo)
  return `/credential-groups/${encodeURIComponent(publicId)}/connect?${query}`
}

/**
 * The stable, secret-free link a person opens to connect one integration for a Credential Group.
 * Safe to show anywhere: the page it opens verifies who is signed in before minting anything.
 */
export function buildCredentialGroupConnectUrl(
  input: Omit<CredentialGroupConnectPathInput, 'optionId'>
): string {
  return `${getBaseUrl()}${buildCredentialGroupConnectPath(input)}`
}

/**
 * Where a started connection goes: the OAuth start for its one option, through the focused link
 * just minted for it, so the person lands at the provider without another click.
 */
export function buildCredentialGroupConnectOAuthStartPath(target: {
  invitationToken: string
  optionId: string
  returnTo?: ConnectReturnDestination
}): string {
  const query = new URLSearchParams({ origin: 'connect' })
  if (target.returnTo) query.set('return', target.returnTo)
  return `/api/credential-groups/enroll/${encodeURIComponent(target.invitationToken)}/oauth/${encodeURIComponent(target.optionId)}?${query}`
}
