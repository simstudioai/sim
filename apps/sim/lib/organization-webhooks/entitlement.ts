import { db } from '@sim/db'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'

/**
 * Whether the organization's plan includes webhooks: the Enterprise check organization API keys
 * use, on by default when billing is off. Read when an endpoint is created or changed, when a
 * delivery is redelivered, and when an event fans out, so a lapsed plan stops deliveries without
 * turning endpoints off. Rotating a secret and turning an endpoint off or deleting it stay open.
 */
export function isOrganizationWebhooksEntitled(organizationId: string): Promise<boolean> {
  return isOrganizationFeatureEntitled(organizationId, true, db, { onError: 'throw' })
}

/** Refuses an operation that would send or change deliveries for an organization without the plan. */
export async function assertOrganizationWebhooksEntitled(organizationId: string): Promise<void> {
  if (!(await isOrganizationWebhooksEntitled(organizationId))) {
    throw new ForbiddenOperationError(
      'ENTERPRISE_PLAN_REQUIRED',
      'Organization webhooks are available on the Enterprise plan'
    )
  }
}
