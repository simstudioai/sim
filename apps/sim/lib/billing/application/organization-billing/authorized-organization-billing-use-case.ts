import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import type {
  OrganizationBillingOperation,
  OrganizationBillingPrincipal,
} from '@/lib/billing/application/organization-billing/operations'
import { organizationBillingSettingsActor } from '@/lib/billing/application/organization-settings-actor'
import { ForbiddenOperationError, type OperationUseCase } from '@/lib/core/application'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'

interface AuthorizedOrganizationBillingContext {
  organizationId: string
  actorUserId: string
  userRole: 'admin' | 'owner'
}

interface AuthorizedOrganizationBillingDefinition<O extends OrganizationBillingOperation, I, R> {
  operation: O
  organizationId(input: I): string
  /** A narrower rule than administrator authority; its refusals are recorded like the rest. */
  authorizeResource?(context: AuthorizedOrganizationBillingContext): void
  execute(args: {
    principal: OrganizationBillingPrincipal
    input: I
    context: AuthorizedOrganizationBillingContext
  }): Promise<R>
}

function requireBillingSettingsPrincipal(
  principal: Principal,
  operation: OrganizationBillingOperation
): asserts principal is OrganizationBillingPrincipal {
  if (!operation.principalKinds.some((kind) => kind === principal.kind)) {
    throw new ForbiddenOperationError(
      'PRINCIPAL_KIND_NOT_PERMITTED',
      `Principal kind ${principal.kind} cannot perform operation ${operation.id}`
    )
  }
}

async function authorizeBillingRead(
  principal: Principal,
  operation: OrganizationBillingOperation,
  organizationId: string
): Promise<{
  principal: OrganizationBillingPrincipal
  context: AuthorizedOrganizationBillingContext
}> {
  requireBillingSettingsPrincipal(principal, operation)
  const actorUserId = await organizationBillingSettingsActor(principal, operation, organizationId)
  const [membership] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorUserId)))
    .limit(1)

  if (!membership) {
    throw new ForbiddenOperationError(
      'ORGANIZATION_MEMBERSHIP_REQUIRED',
      'Organization membership is required to read billing information'
    )
  }
  if (membership.role !== 'admin' && membership.role !== 'owner') {
    throw new ForbiddenOperationError(
      'ORGANIZATION_ADMIN_REQUIRED',
      'Organization admin or owner authority is required to read billing information'
    )
  }
  return { principal, context: { organizationId, actorUserId, userRole: membership.role } }
}

/**
 * Authorizes the organization payer read once and carries the canonical role into
 * presentation. Billing settings require current administrator authority, including
 * plan and seat reads that do not load usage analytics.
 */
export function defineAuthorizedOrganizationBillingUseCase<
  const O extends OrganizationBillingOperation,
  I,
  R,
>(definition: AuthorizedOrganizationBillingDefinition<O, I, R>): OperationUseCase<O, I, R> {
  return {
    operation: definition.operation,
    async execute({ principal, input }) {
      const { operation } = definition
      const organizationId = definition.organizationId(input)
      const target = { workspaceId: null, organizationId }
      const authorized = await withRefusalAudit({ principal, operation, target }, async () => {
        const authorization = await authorizeBillingRead(principal, operation, organizationId)
        definition.authorizeResource?.(authorization.context)
        return authorization
      })
      return definition.execute({ ...authorized, input })
    },
  }
}
