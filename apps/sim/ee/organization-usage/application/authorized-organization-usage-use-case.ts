import type { Principal } from '@sim/auth/principal'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import {
  type ResolvedUsagePeriod,
  resolveSubscriptionUsagePeriodOrDefault,
} from '@/lib/billing/core/reporting-period'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import { ForbiddenOperationError, type OperationUseCase } from '@/lib/core/application'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import {
  recordProjectedUseCaseAuditEntries,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application/authorized-workspace-use-case'
import {
  authorizeOrganizationAuthority,
  requireAllowedOrganizationPrincipal,
} from '@/lib/core/application/organization-authorization'
import { isUsageMonitoringEnabled } from '@/lib/core/config/env-flags'
import type {
  OrganizationUsageOperation,
  OrganizationUsagePrincipal,
} from '@/ee/organization-usage/application/operations'

export interface AuthorizedOrganizationUsageContext {
  organizationId: string
  billingEntity: BillingEntity
  /**
   * Resolved once per request and shared by every query in the use case. Re-resolving
   * per query is how the tiles, the chart, and the event log would come to describe
   * three slightly different windows.
   */
  period: ResolvedUsagePeriod
  /** The payer's subscription, already loaded to resolve {@link period}. */
  subscription: Awaited<ReturnType<typeof getOrganizationSubscription>>
}

interface AuthorizedOrganizationUsageDefinition<O extends OrganizationUsageOperation, I, R> {
  operation: O
  organizationId(input: I): string
  execute(args: {
    principal: OrganizationUsagePrincipal
    input: I
    context: AuthorizedOrganizationUsageContext
  }): Promise<R>
  projectAudit?(args: { input: I; result: R }): WorkspaceUseCaseAuditEntry
}

/** Narrows to the principal kinds usage operations name; the shared check refuses the rest. */
function requireOrganizationUsagePrincipal(
  principal: Principal,
  operation: OrganizationUsageOperation
): asserts principal is OrganizationUsagePrincipal {
  requireAllowedOrganizationPrincipal(principal, operation)
}

/**
 * Organization-wide usage requires admin or owner authority, current credential policy,
 * and usage-monitoring entitlement. Workspace admin authority alone is insufficient. An
 * organization API key stands in for that authority on the operations that admit it.
 */
export function defineAuthorizedOrganizationUsageUseCase<
  const O extends OrganizationUsageOperation,
  I,
  R,
>(definition: AuthorizedOrganizationUsageDefinition<O, I, R>): OperationUseCase<O, I, R> {
  return {
    operation: definition.operation,
    async execute({ principal, input, request }) {
      const { operation } = definition
      const organizationId = definition.organizationId(input)
      const billingEntity: BillingEntity = { type: 'organization', id: organizationId }

      /** A member with admin authority, or an organization key the operation admits. */
      const target = { workspaceId: null, organizationId }
      const usagePrincipal = await withRefusalAudit({ principal, operation, target }, async () => {
        requireOrganizationUsagePrincipal(principal, operation)
        await authorizeOrganizationAuthority(principal, operation, { organizationId })
        return principal
      })

      /**
       * One call covers both the plan and the deployment: with billing on it checks
       * the enterprise plan; with billing off — a self-hosted deployment, where there
       * is no plan to consult — it answers `USAGE_MONITORING_ENABLED`. That is the
       * same flag the navigation gate reads, so a section can never be visible here
       * and rejected there. Calling `isOrganizationOnEnterprisePlan` directly would
       * answer `true` for every self-hosted organization.
       *
       * The subscription is loaded alongside rather than after: nothing is returned
       * before the gate decides, and every usage read pays this round trip first.
       */
      const [entitled, subscription] = await Promise.all([
        isOrganizationFeatureEntitled(organizationId, isUsageMonitoringEnabled),
        getOrganizationSubscription(organizationId),
      ])
      if (!entitled) {
        throw new ForbiddenOperationError(
          'ENTERPRISE_PLAN_REQUIRED',
          'Active enterprise subscription required'
        )
      }

      const period = resolveSubscriptionUsagePeriodOrDefault(subscription ?? {})

      const result = await definition.execute({
        principal: usagePrincipal,
        input,
        context: { organizationId, billingEntity, period, subscription },
      })
      if (definition.projectAudit) {
        recordProjectedUseCaseAuditEntries(
          definition.operation,
          null,
          principal,
          request,
          [definition.projectAudit({ input, result })],
          organizationId
        )
      }
      return result
    },
  }
}
