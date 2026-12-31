import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db, dbReplica } from '@sim/db'
import { getUserUsageLimitInfo, updateUserUsageLimit } from '@/lib/billing'
import { getOrganizationBillingSummary } from '@/lib/billing/application/organization-billing/get-organization-billing-summary'
import { organizationBillingSettingsActor } from '@/lib/billing/application/organization-settings-actor'
import {
  type UsageLimitReadInput,
  usageLimitReadSchema,
  type UsageLimitUpdateInput,
  usageLimitUpdateSchema,
} from '@/lib/billing/application/usage-limit-validation'
import {
  getOrganizationBillingData,
  isOrganizationOwnerOrAdmin,
  updateOrganizationUsageLimit,
} from '@/lib/billing/core/organization'
import { assertOperationCapability, type OperationUseCase } from '@/lib/core/application'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isTimeoutOrTransientDatabaseReadError } from '@/lib/db/read-retry'
import type { DbClient } from '@/lib/db/types'
import type { UserAccountOperation } from '@/lib/users/application/operations'
import { authorizeAccountPreferences } from '@/lib/users/application/preferences-authorization'

function defineUsageLimitOperation<const Id extends string>(id: Id) {
  /** permission-group-exempt: usage caps belong to the current account or an administered billing organization. */
  const operation = {
    id,
    capability: 'none',
    principalKinds: Object.freeze(['session', 'delegated', 'organization_delegated'] as const),
    delegationAudience: 'sim:settings',
  } satisfies UserAccountOperation
  assertOperationCapability(operation)
  return Object.freeze(operation)
}
export const usageLimitOperations = {
  // permission-group-exempt: usage caps are account or billing administrator controls.
  read: defineUsageLimitOperation('billing.usage_limits.read'),
  // permission-group-exempt: usage caps are account or billing administrator controls.
  update: defineUsageLimitOperation('billing.usage_limits.update'),
} as const
async function organizationActor(
  principal: Principal,
  operation: UserAccountOperation,
  organizationId: string
) {
  if (principal.kind !== 'session' && principal.kind !== 'organization_delegated')
    throw new OrchestrationError('forbidden', 'Organization billing delegation is required')
  const target = { workspaceId: null, organizationId }
  return withRefusalAudit({ principal, operation, target }, async () => {
    const userId = await organizationBillingSettingsActor(principal, operation, organizationId)
    if (!(await isOrganizationOwnerOrAdmin(userId, organizationId)))
      throw new OrchestrationError('forbidden', 'Permission denied')
    return userId
  })
}
type PersonalResult = {
  success: true
  context: 'user'
  userId: string
  organizationId: string | null
  data: Awaited<ReturnType<typeof getUserUsageLimitInfo>>
}
type OrganizationResult = {
  success: true
  context: 'organization'
  userId: string
  organizationId: string
  data: Awaited<ReturnType<typeof loadOrganizationLimitData>>
}
export type UsageLimitResult = PersonalResult | OrganizationResult

async function loadOrganizationLimitData(
  principal: Principal,
  organizationId: string,
  executor: DbClient,
  pagination?: { limit: number; offset: number }
) {
  // The overview reads the usage total, so the summary skips its own; the member-limit counts sum
  // every member's period and nothing on this surface needs them.
  const [data, summary] = await Promise.all([
    getOrganizationBillingData(organizationId, executor, {
      ...pagination,
      includeMemberUsageCounts: false,
    }),
    getOrganizationBillingSummary.execute({
      principal,
      input: { organizationId, includeUsage: false },
    }),
  ])
  if (!data) return null
  return {
    ...data,
    subscriptionState: summary.subscriptionState,
    hasSubscription: summary.subscriptionStatus !== null,
    creditBalance: summary.creditBalance,
    billingInterval: summary.billingInterval,
    cancelAtPeriodEnd: summary.cancelAtPeriodEnd,
    billingBlocked: summary.billingBlocked,
    billingBlockedReason: summary.billingBlockedReason,
    blockedByOrgOwner: summary.blockedByOrgOwner,
    upgradeWorkspaceId: summary.upgradeWorkspaceId,
  }
}

/**
 * The billing data returned after an organization's limit is saved. The limit is already written,
 * so a read that runs out of time or hits a transient error answers with no data rather than
 * reporting the save as failed.
 */
async function loadOrganizationLimitDataAfterUpdate(principal: Principal, organizationId: string) {
  try {
    // On the primary, so it shows the limit just written.
    return await loadOrganizationLimitData(principal, organizationId, db)
  } catch (error) {
    if (!isTimeoutOrTransientDatabaseReadError(error)) throw error
    return null
  }
}

/** Reads the same budget data that backs the account and organization cap controls. */
export const readUsageLimit: OperationUseCase<
  typeof usageLimitOperations.read,
  UsageLimitReadInput,
  UsageLimitResult
> = {
  operation: usageLimitOperations.read,
  async execute({ principal, input }) {
    const parsed = usageLimitReadSchema.safeParse(input)
    if (!parsed.success)
      throw new OrchestrationError(
        'validation',
        parsed.error.issues[0]?.message ?? 'Invalid usage limit request'
      )
    const query = parsed.data
    if (query.context === 'organization') {
      if (!query.organizationId)
        throw new OrchestrationError(
          'validation',
          'Organization ID is required when context=organization'
        )
      const actorId = await organizationActor(
        principal,
        usageLimitOperations.read,
        query.organizationId
      )
      if (principal.kind === 'organization_delegated' && query.userId && query.userId !== actorId)
        throw new OrchestrationError(
          'forbidden',
          'Usage actor must match the authenticated account'
        )
      const data = await loadOrganizationLimitData(principal, query.organizationId, dbReplica, {
        limit: query.memberLimit,
        offset: query.memberOffset,
      })
      return {
        success: true,
        context: 'organization',
        userId: query.userId ?? actorId,
        organizationId: query.organizationId,
        data,
      }
    }
    const actorId = await authorizeAccountPreferences(principal, usageLimitOperations.read)
    if (query.userId && query.userId !== actorId)
      throw new OrchestrationError('forbidden', "Cannot view other users' usage information")
    return {
      success: true,
      context: 'user',
      userId: actorId,
      organizationId: query.organizationId ?? null,
      data: await getUserUsageLimitInfo(actorId),
    }
  },
}

/** Updates a spending cap through existing plan/minimum/blocked-billing checks; never purchases a plan. */
export const updateUsageLimit: OperationUseCase<
  typeof usageLimitOperations.update,
  UsageLimitUpdateInput,
  UsageLimitResult
> = {
  operation: usageLimitOperations.update,
  async execute({ principal, input, request }) {
    const parsed = usageLimitUpdateSchema.safeParse(input)
    if (!parsed.success)
      throw new OrchestrationError(
        'validation',
        parsed.error.issues[0]?.message ?? 'Invalid usage limit request'
      )
    const command = parsed.data
    if (command.context === 'organization') {
      if (!command.organizationId)
        throw new OrchestrationError(
          'validation',
          'Organization ID is required when context is organization'
        )
      const actorId = await organizationActor(
        principal,
        usageLimitOperations.update,
        command.organizationId
      )
      const result = await updateOrganizationUsageLimit(command.organizationId, command.limit)
      if (!result.success) throw new OrchestrationError('validation', result.error)
      const changes = auditChanges(
        { usageLimit: result.previousLimit },
        { usageLimit: result.limit }
      )
      if (changes.length > 0) {
        recordProjectedUseCaseAuditEntries(
          usageLimitOperations.update,
          null,
          principal,
          request,
          [
            {
              action: AuditAction.ORGANIZATION_UPDATED,
              resourceType: AuditResourceType.ORGANIZATION,
              resourceId: command.organizationId,
              description: 'Changed the organization usage limit',
              metadata: { changes },
            },
          ],
          command.organizationId
        )
      }
      return {
        success: true,
        context: 'organization',
        userId: actorId,
        organizationId: command.organizationId,
        data: await loadOrganizationLimitDataAfterUpdate(principal, command.organizationId),
      }
    }
    const actorId = await authorizeAccountPreferences(principal, usageLimitOperations.update)
    const result = await updateUserUsageLimit(actorId, command.limit)
    if (!result.success)
      throw new OrchestrationError('validation', result.error ?? 'Failed to update usage limit')
    return {
      success: true,
      context: 'user',
      userId: actorId,
      organizationId: command.organizationId ?? null,
      data: await getUserUsageLimitInfo(actorId),
    }
  },
}
