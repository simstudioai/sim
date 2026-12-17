import type {
  AttributedUsageLimitsResult,
  BillingAttributionSnapshot,
} from '@/lib/billing/core/attribution'

/**
 * The actor's secondary limit, held in KEYS[3] alongside the payer pool: their member cap, or,
 * in a workspace with a credit budget, that budget (SIM-1156). The two never apply together, so
 * a reservation holds at most one.
 */
export type SecondaryReservationConstraint =
  | {
      kind: 'member'
      organizationId: string
      actorUserId: string
      currentUsage: number
      limit: number
    }
  | {
      kind: 'workspace'
      organizationId: string
      workspaceId: string
      currentUsage: number
      limit: number
    }

/**
 * The secondary constraint an attributed usage check found for the actor: the workspace budget
 * when one applied, else a member cap that is set; none outside an organization or without a cap.
 */
export function secondaryReservationConstraint(
  attribution: Pick<BillingAttributionSnapshot, 'organizationId' | 'workspaceId' | 'actorUserId'>,
  usage: Pick<AttributedUsageLimitsResult, 'memberUsage' | 'workspaceUsage'>
): SecondaryReservationConstraint | undefined {
  const { organizationId, workspaceId } = attribution
  if (!organizationId) return undefined
  if (usage.workspaceUsage && workspaceId) {
    const { currentUsage, limit } = usage.workspaceUsage
    return { kind: 'workspace', organizationId, workspaceId, currentUsage, limit }
  }
  const memberLimit = usage.memberUsage?.limit
  if (usage.memberUsage && memberLimit !== null && memberLimit !== undefined) {
    return {
      kind: 'member',
      organizationId,
      actorUserId: attribution.actorUserId,
      currentUsage: usage.memberUsage.currentUsage,
      limit: memberLimit,
    }
  }
  return undefined
}
