import { db } from '@sim/db'
import { isOrganizationBillingBlocked } from '@/lib/billing/core/access'
import { getOrganizationSubscriptionUsable } from '@/lib/billing/core/subscription'
import { getWorkspaceOwnerSubscriptionAccess } from '@/lib/billing/core/workspace-access'
import { isEnterprise } from '@/lib/billing/plan-helpers'
import { hasPaidSubscriptionStatus } from '@/lib/billing/subscriptions/utils'
import { isCredentialGroupsEnabled, isHosted } from '@/lib/core/config/env-flags'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { isCredentialGroupsAvailable } from '@/lib/credential-groups/availability'
import type { DbOrTx } from '@/lib/db/types'

/** Workspace callers inherit their canonical organization's entitlement; authorization remains separate. */
export async function isScopedCredentialGroupsAvailable(
  scope: ResourceScope,
  executor: DbOrTx = db
): Promise<boolean> {
  if (scope.kind === 'workspace') {
    const ownerBilling = await getWorkspaceOwnerSubscriptionAccess(scope.workspaceId, executor)
    return isCredentialGroupsAvailable({
      organizationId: ownerBilling.organizationId,
      ownerBilling,
    })
  }
  if (!isHosted) return isCredentialGroupsEnabled
  const [subscription, blocked] = await Promise.all([
    getOrganizationSubscriptionUsable(scope.organizationId, { onError: 'throw', executor }),
    isOrganizationBillingBlocked(scope.organizationId, executor),
  ])
  return (
    !blocked && hasPaidSubscriptionStatus(subscription?.status) && isEnterprise(subscription?.plan)
  )
}
