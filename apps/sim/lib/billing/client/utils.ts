import type { WorkspaceOwnerBilling } from '@/lib/api/contracts/workspaces'
import { isMaxTier } from '@/lib/billing/plan-helpers'
import { hasUsableSubscriptionAccess } from '@/lib/billing/subscriptions/utils'

/**
 * What a subscription unlocks, from its billed account's plan fields. Only an active, unblocked
 * subscription grants access.
 */
export function getSubscriptionAccessState(
  subscription: Partial<WorkspaceOwnerBilling> | null | undefined
) {
  const billingBlocked = Boolean(subscription?.billingBlocked)
  const hasUsablePaidAccess = hasUsableSubscriptionAccess(
    subscription?.status ?? null,
    billingBlocked
  )
  // Team-management features (invitations, seats, roles) are available on
  // any paid subscription attached to an organization — including `pro_*`
  // plans that have been transferred to an org. Plan-name gating would
  // miss those.
  const hasUsableTeamAccess =
    hasUsablePaidAccess &&
    Boolean(subscription?.isOrgScoped || subscription?.isTeam || subscription?.isEnterprise)
  const hasUsableEnterpriseAccess = hasUsablePaidAccess && Boolean(subscription?.isEnterprise)
  // isMaxTier is the same predicate the server gates use, so a Max-gated surface
  // can never render unlocked against an API that will refuse it.
  const hasUsableMaxAccess = hasUsablePaidAccess && isMaxTier(subscription?.plan ?? 'free')

  return {
    billingBlocked,
    hasUsablePaidAccess,
    hasUsableTeamAccess,
    hasUsableEnterpriseAccess,
    hasUsableMaxAccess,
  }
}
