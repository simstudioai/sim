import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { organization, subscription, user, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateShortId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, inArray } from 'drizzle-orm'
import { adminCreditOperations } from '@/lib/admin/credits/operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { requireAdminOrganization, requireAdminUser } from '@/lib/admin/records'
import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { addCredits, getCreditBalanceForEntity } from '@/lib/billing/credits/balance'
import { setUsageLimitForCredits } from '@/lib/billing/credits/purchase'
import { isPaid } from '@/lib/billing/plan-helpers'
import { addSponsoredTeamCredit } from '@/lib/billing/sponsorships/team-limit'
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  getEffectiveSeats,
  isOrgScopedSubscription,
} from '@/lib/billing/subscriptions/utils'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('AdminCredits')

interface IssueCreditsInput {
  userId?: string
  email?: string
  amount: number
  reason?: string
}

async function resolveTargetUser(input: IssueCreditsInput) {
  if (input.userId) {
    return requireAdminUser(input.userId, { id: user.id, email: user.email })
  }
  if (!input.email) {
    throw new OrchestrationError('validation', 'Either userId or email is required')
  }
  const [found] = await db
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(eq(user.email, normalizeEmail(input.email)))
    .limit(1)
  if (!found) throw new OrchestrationError('not_found', 'User with email not found')
  return found
}

/**
 * Issues credits to the entity a user's highest-priority paid subscription bills: the organization
 * when it is org-scoped, otherwise the user. The usage limit is raised so the credits can be spent.
 */
export const issueAdminCredits = defineAdminUseCase(
  adminCreditOperations.issue,
  async ({ input, request }: AdminUseCaseArgs<IssueCreditsInput>) => {
    const { amount, reason } = input
    const target = await resolveTargetUser(input)
    const resolvedUserId = target.id
    const userEmail: string | null = target.email

    const userSubscription = await getHighestPrioritySubscription(resolvedUserId)
    if (!userSubscription || !isPaid(userSubscription.plan)) {
      throw new OrchestrationError(
        'validation',
        'User must have an active Pro, Team, or Enterprise subscription to receive credits'
      )
    }

    let entityType: 'user' | 'organization'
    let entityId: string
    let seats: number | null = null

    if (isOrgScopedSubscription(userSubscription, resolvedUserId)) {
      entityType = 'organization'
      entityId = userSubscription.referenceId

      await requireAdminOrganization(entityId)

      const [subData] = await db
        .select()
        .from(subscription)
        .where(
          and(
            eq(subscription.referenceId, entityId),
            inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
          )
        )
        .limit(1)
      seats = getEffectiveSeats(subData)
    } else {
      entityType = 'user'
      entityId = resolvedUserId

      const [existingStats] = await db
        .select({ id: userStats.id })
        .from(userStats)
        .where(eq(userStats.userId, entityId))
        .limit(1)
      if (!existingStats) {
        await db.insert(userStats).values({ id: generateShortId(), userId: entityId })
      }
    }

    // A sponsored Team's credit, its pending period's settlement and its limit change together.
    const sponsoredTeam =
      entityType === 'organization' && (await addSponsoredTeamCredit(entityId, amount))
    if (!sponsoredTeam) await addCredits(entityType, entityId, amount)

    const newCreditBalance = await getCreditBalanceForEntity(entityType, entityId)
    if (!sponsoredTeam) {
      await setUsageLimitForCredits(entityType, entityId, userSubscription, seats, newCreditBalance)
    }
    const newUsageLimit = await readUsageLimit(entityType, entityId)

    logger.info('Issued credits', {
      resolvedUserId,
      userEmail,
      entityType,
      entityId,
      amount,
      newCreditBalance,
      newUsageLimit,
      reason: reason || 'No reason provided',
    })

    recordAudit({
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.CREDIT_ISSUED,
      resourceType: AuditResourceType.BILLING,
      resourceId: entityId,
      description: `Admin API issued $${Number(amount).toFixed(2)} credits to ${entityType} ${entityId}`,
      metadata: {
        targetUserId: resolvedUserId,
        ...(entityType === 'organization'
          ? { targetOrgId: entityId, organizationId: entityId }
          : {}),
        entityType,
        amount,
        currency: 'usd',
        reason: reason || null,
        newCreditBalance,
      },
      request,
    })

    return {
      data: {
        success: true as const,
        userId: resolvedUserId,
        userEmail,
        entityType,
        entityId,
        amount,
        newCreditBalance,
        newUsageLimit,
      },
    }
  }
)

async function readUsageLimit(entityType: 'user' | 'organization', entityId: string) {
  if (entityType === 'organization') {
    const [row] = await db
      .select({ orgUsageLimit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, entityId))
      .limit(1)
    return Number.parseFloat(row?.orgUsageLimit || '0')
  }
  const [row] = await db
    .select({ currentUsageLimit: userStats.currentUsageLimit })
    .from(userStats)
    .where(eq(userStats.userId, entityId))
    .limit(1)
  return Number.parseFloat(row?.currentUsageLimit || '0')
}
