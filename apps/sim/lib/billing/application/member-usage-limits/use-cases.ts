import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { memberUsageLimitOperations } from '@/lib/billing/application/member-usage-limits/operations'
import type { MemberCreditLimit } from '@/lib/billing/application/usage-limit-validation'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { creditsToDollars, dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  getOrgDefaultMemberUsageLimit,
  getOrgMemberUsageForCurrentPeriod,
  getOrgMemberUsageLimit,
  isOrgMemberUsageLimitTarget,
  type OrgMemberUsageLimit,
  setOrgDefaultMemberUsageLimit,
  setOrgMemberUsageLimit,
} from '@/lib/billing/organizations/member-limits'
import {
  acquireOrganizationMutationLock,
  acquireOrganizationUserMutationLocks,
} from '@/lib/billing/organizations/membership'
import { resolveBillingInterval } from '@/lib/billing/subscriptions/utils'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import {
  authorizeOrganizationAuthority,
  type OrganizationContextFor,
} from '@/lib/core/application/organization-authorization'
import { isHosted } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('OrganizationMemberUsageLimits')

interface OrganizationMemberUsageLimitInput {
  organizationId: string
  userId: string
}

/** A member or the organization's key; both admit a key (with their own scopes), and both only read `input`. */
type MemberUsageLimitReadContext = OrganizationUseCaseContext<
  OrganizationMemberUsageLimitInput,
  OrganizationContextFor<typeof memberUsageLimitOperations.read>
>

export interface UpdateOrganizationMemberUsageLimitInput extends OrganizationMemberUsageLimitInput {
  /** Whole credits, `'unlimited'` for no cap, or null to clear the member's own setting. */
  creditLimit: MemberCreditLimit
}

export interface UpdateOrganizationDefaultMemberUsageLimitInput {
  organizationId: string
  creditLimit: number | null
}

/** The member's own setting, in the terms an update gives it. */
function ownCreditLimit(cap: OrgMemberUsageLimit): MemberCreditLimit {
  return cap.source === 'member' ? (toCredits(cap.memberLimit) ?? 'unlimited') : null
}

function toCredits(dollars: number | null): number | null {
  return dollars === null ? null : dollarsToCredits(dollars)
}

/** Used before HTTP parsing as well as within the authorized application lifecycle. */
export function requireHostedMemberUsageLimits() {
  if (!isHosted) throw new OrchestrationError('not_found', 'Not found')
}

async function requireMemberUsageLimitTarget({ input }: MemberUsageLimitReadContext) {
  requireHostedMemberUsageLimits()
  if (!(await isOrgMemberUsageLimitTarget(input.organizationId, input.userId))) {
    throw new OrchestrationError('not_found', 'Member not found')
  }
}

export const getOrganizationMemberUsageLimit = defineAuthorizedOrganizationUseCase({
  operation: memberUsageLimitOperations.read,
  authorizeResource: requireMemberUsageLimitTarget,
  async execute({ input }: MemberUsageLimitReadContext) {
    const [cap, subscription] = await Promise.all([
      getOrgMemberUsageLimit(input.organizationId, input.userId),
      getOrganizationSubscription(input.organizationId),
    ])
    const used = await getOrgMemberUsageForCurrentPeriod(
      input.organizationId,
      input.userId,
      subscription
    )
    return {
      creditsUsed: dollarsToCredits(used),
      creditLimit: toCredits(cap.limit),
      limitSource: cap.source,
      memberCreditLimit: toCredits(cap.memberLimit),
      defaultCreditLimit: toCredits(cap.defaultLimit),
      isOrganizationOwner: cap.isOrganizationOwner,
      billingInterval: resolveBillingInterval(subscription),
    }
  },
})

export const updateOrganizationMemberUsageLimit = defineAuthorizedOrganizationUseCase({
  operation: memberUsageLimitOperations.update,
  authorizeResource: requireMemberUsageLimitTarget,
  async execute({
    principal,
    input,
    context,
  }: OrganizationUseCaseContext<
    UpdateOrganizationMemberUsageLimitInput,
    OrganizationContextFor<typeof memberUsageLimitOperations.update>
  >) {
    const { organizationId, userId, creditLimit } = input
    const actingUserId = 'userId' in context ? context.userId : undefined
    const previousCreditLimit = await db.transaction(async (tx) => {
      await acquireOrganizationUserMutationLocks(tx, { userId, organizationIds: [organizationId] })
      await authorizeOrganizationAuthority(principal, memberUsageLimitOperations.update, input, {
        executor: tx,
        forUpdate: true,
      })
      if (
        !(await isOrgMemberUsageLimitTarget(organizationId, userId, {
          executor: tx,
          forShare: true,
        }))
      ) {
        throw new OrchestrationError('not_found', 'Member not found')
      }
      const previous = await getOrgMemberUsageLimit(organizationId, userId, tx)
      await setOrgMemberUsageLimit(
        organizationId,
        userId,
        typeof creditLimit === 'number' ? creditsToDollars(creditLimit) : creditLimit,
        actingUserId,
        tx
      )
      return ownCreditLimit(previous)
    })
    logger.info('Updated per-member usage limit', {
      organizationId,
      memberId: userId,
      creditLimit,
      updatedBy: actingUserId,
    })
    return { creditLimit, previousCreditLimit }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORG_MEMBER_USAGE_LIMIT_CHANGED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description:
      result.creditLimit === null
        ? `Cleared the credit limit for member ${input.userId}`
        : result.creditLimit === 'unlimited'
          ? `Removed the credit limit for member ${input.userId}, who is exempt from the organization default`
          : `Set credit limit for member ${input.userId} to ${result.creditLimit} credits`,
    metadata: {
      targetUserId: input.userId,
      creditLimit: result.creditLimit,
      previousCreditLimit: result.previousCreditLimit,
    },
  }),
})

export const getOrganizationDefaultMemberUsageLimit = defineAuthorizedOrganizationUseCase({
  operation: memberUsageLimitOperations.readDefault,
  authorizeResource: requireHostedMemberUsageLimits,
  async execute({ input }) {
    return { creditLimit: toCredits(await getOrgDefaultMemberUsageLimit(input.organizationId)) }
  },
})

export const updateOrganizationDefaultMemberUsageLimit = defineAuthorizedOrganizationUseCase({
  operation: memberUsageLimitOperations.updateDefault,
  authorizeResource: requireHostedMemberUsageLimits,
  /**
   * Same lock order as the member cap write: the organization mutation lock first (which role
   * changes also take, so a demotion cannot land mid-write), then the actor's admin role is
   * rechecked under its member row lock, then the organization row is locked to read the
   * previous default for the audit and written.
   */
  async execute({
    principal,
    input,
  }: OrganizationUseCaseContext<
    UpdateOrganizationDefaultMemberUsageLimitInput,
    OrganizationContextFor<typeof memberUsageLimitOperations.updateDefault>
  >) {
    const { organizationId, creditLimit } = input
    const previousCreditLimit = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      await authorizeOrganizationAuthority(
        principal,
        memberUsageLimitOperations.updateDefault,
        input,
        {
          executor: tx,
          forUpdate: true,
        }
      )
      const previous = await getOrgDefaultMemberUsageLimit(organizationId, tx, { forUpdate: true })
      await setOrgDefaultMemberUsageLimit(
        organizationId,
        creditLimit === null ? null : creditsToDollars(creditLimit),
        tx
      )
      return toCredits(previous)
    })
    return { creditLimit, previousCreditLimit }
  },
  projectAudit: ({ input, result }) =>
    result.creditLimit === result.previousCreditLimit
      ? []
      : {
          action: AuditAction.ORG_DEFAULT_MEMBER_USAGE_LIMIT_CHANGED,
          resourceType: AuditResourceType.ORGANIZATION,
          resourceId: input.organizationId,
          description:
            result.creditLimit === null
              ? 'Cleared the default member credit limit'
              : `Set the default member credit limit to ${result.creditLimit} credits`,
          metadata: {
            creditLimit: result.creditLimit,
            previousCreditLimit: result.previousCreditLimit,
          },
        },
})
