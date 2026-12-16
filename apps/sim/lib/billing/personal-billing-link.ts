import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { APP_ENTRY_PATH, organizationRoutes } from '@/lib/navigation/paths'
import { getUserOrganization } from '@/lib/organizations/membership-read'

/**
 * Where a person manages their own subscription in the product. A personal organization bills its
 * owner, so its Subscription page is theirs, with `subpath` (`credit-usage`) beneath it. A team
 * member has no personal organization: their own plan sits in General settings of the
 * organization they land on, under Personal billing, as does everyone's on a deployment without
 * billing. Someone in no organization yet goes to the app entry, which creates their first one.
 */
export async function personalBillingPath(userId: string, subpath = ''): Promise<string> {
  const membership = await getUserOrganization(userId)
  if (!membership) return APP_ENTRY_PATH
  const routes = organizationRoutes(membership.organizationId)
  if (!isBillingEnabled || membership.kind !== 'personal') return routes.settingsSection('general')
  return routes.settingsSection(subpath ? `billing/${subpath}` : 'billing')
}
