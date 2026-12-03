import { getBaseUrl } from '@/lib/core/utils/urls'

/** Destinations the connect page may offer a button back to once the account is connected. */
export type CredentialGroupConnectReturnKey = 'slack'

/**
 * The stable link that asks a person to connect one integration in an organization's
 * Credential Group. It carries no secret: the page verifies the signed-in person against
 * their own enrollment before minting anything, so the link is safe to show a workflow
 * or to copy from the People tab.
 */
export function buildCredentialGroupConnectUrl({
  publicId,
  provider,
  returnKey,
}: {
  publicId: string
  /** Credential provider ID of the group option to connect (for example `google-email`). */
  provider: string
  returnKey?: CredentialGroupConnectReturnKey
}): string {
  if (!publicId.trim()) throw new Error('Credential group public ID is required')
  if (!provider.trim()) throw new Error('Credential provider is required')
  const url = new URL(
    `/credential-groups/${encodeURIComponent(publicId)}/connect`,
    `${getBaseUrl()}/`
  )
  url.searchParams.set('provider', provider)
  if (returnKey) url.searchParams.set('return', returnKey)
  return url.toString()
}
