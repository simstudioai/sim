import { getBaseUrl } from '@/lib/core/utils/urls'
import type { CREDENTIAL_GROUP_SLACK_RETURN_KEYWORD } from '@/lib/credential-groups/return-url'

interface CredentialGroupConnectPathInput {
  publicId: string
  provider: string
  optionId?: string
  /** The raw `return` query value; the connect page honours only the keyword `slack`. */
  returnValue?: string
}

/** The connect page's path and query, relative to the app origin. */
export function buildCredentialGroupConnectPath({
  publicId,
  provider,
  optionId,
  returnValue,
}: CredentialGroupConnectPathInput): string {
  const query = new URLSearchParams({ provider })
  if (optionId) query.set('optionId', optionId)
  if (returnValue) query.set('return', returnValue)
  return `/credential-groups/${encodeURIComponent(publicId)}/connect?${query}`
}

/**
 * The stable, secret-free link a person opens to connect one integration for a Credential Group.
 * Safe to show anywhere: the page it opens verifies who is signed in before minting anything.
 */
export function buildCredentialGroupConnectUrl({
  publicId,
  provider,
  returnKey,
}: {
  publicId: string
  provider: string
  returnKey?: typeof CREDENTIAL_GROUP_SLACK_RETURN_KEYWORD
}): string {
  return `${getBaseUrl()}${buildCredentialGroupConnectPath({ publicId, provider, returnValue: returnKey })}`
}

/** Where a resolved connect link continues: the enrollment page, focused on its one option. */
export function buildCredentialGroupConnectHandoffPath(target: {
  invitationToken: string
  optionId: string
  returnUrl?: string
}): string {
  const query = new URLSearchParams({ optionId: target.optionId, returnTo: 'connect' })
  if (target.returnUrl) query.set('return', target.returnUrl)
  return `/credential-groups/enroll/${encodeURIComponent(target.invitationToken)}?${query}`
}
