import { db } from '@sim/db'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'

/**
 * Whether the organization's plan includes webhooks: the Enterprise check organization API keys
 * use, on by default when billing is off. Read when an endpoint is created or changed and when an
 * event fans out, so a lapsed plan stops deliveries without turning endpoints off.
 */
export function isOrganizationWebhooksEntitled(organizationId: string): Promise<boolean> {
  return isOrganizationFeatureEntitled(organizationId, true, db, { onError: 'throw' })
}
