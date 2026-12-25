import type { OAuthAccessTokenPrincipal, PersonalApiKeyPrincipal } from '@sim/auth/principal'
import { getUserOrganization } from '@/lib/billing/organizations/membership'
import { PersonalApiKeysDisabledError } from '@/lib/core/application/workspace-authorization'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { principalSubject } from '@/lib/permission-groups/governed-subject'
import { requireOAuthAppAllowed } from '@/lib/permission-groups/oauth-client-access'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

/**
 * Refuses a personal API key or OAuth token on a read that names no workspace, where
 * `requireUserCredentialCapabilities` has no workspace to resolve a group for. Left out, the
 * narrower scope would be the guarded one: a key an organization withholds from a workspace's
 * billing would still read the account's by omitting the workspace.
 *
 * Decided by the caller's account-level config: the default group of their organization plus
 * their grants that apply everywhere. A no-op for someone in no organization, or whom no group
 * governs. Not exported from the `@/lib/core/application` barrel: reading the caller's
 * organization loads the billing graph, which the authorization funnel must not.
 *
 * permission-group-enforced: personal_api_key.use — an account-scoped read never reaches the workspace funnel.
 */
export async function requireAccountCredentialAllowed(
  principal: PersonalApiKeyPrincipal | OAuthAccessTokenPrincipal
): Promise<void> {
  const membership = await getUserOrganization(principal.userId)
  if (!membership?.organizationId) return
  const config = await getUserPermissionConfigForOrganization(
    membership.organizationId,
    principalSubject(principal, principal.userId)
  )
  if (principal.kind === 'oauth_access_token') {
    await requireOAuthAppAllowed(config, principal.clientId)
  } else if (capabilityDeniedBy('personal_api_key.use', config)) {
    throw new PersonalApiKeysDisabledError()
  }
}
