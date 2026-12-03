import { getBaseUrl } from '@/lib/core/utils/urls'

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
  returnKey?: 'slack'
}): string {
  const query = new URLSearchParams({ provider })
  if (returnKey) query.set('return', returnKey)
  return `${getBaseUrl()}/credential-groups/${encodeURIComponent(publicId)}/connect?${query}`
}
