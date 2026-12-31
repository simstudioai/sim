import type { Principal } from '@sim/auth/principal'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  authorizeOrganizationOperation,
  type OrganizationAuthorizationContext,
  type OrganizationMembershipContext,
} from '@/lib/core/application/organization-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import { type OperationRefusal, recordOperationRefusal } from '@/lib/core/application/refusal-audit'

/**
 * Runs the authorization of an attempt, recording a refusal exactly as it was thrown, and any
 * restriction only the caller's admin exemption let them past. A wrapper that rewords its refusals
 * authorizes inside this, so the entry keeps the real cause.
 */
export async function withRefusalAudit<T>(
  { target, ...attempt }: Omit<OperationRefusal, 'error'>,
  authorize: () => Promise<T>
): Promise<T> {
  try {
    return await withExemptionAudit(attempt, authorize)
  } catch (error) {
    /** A kind of credential is refused whatever it names, so that one belongs to its own tenant. */
    const isCredentialKind =
      error instanceof ForbiddenOperationError &&
      error.detailCode === 'PRINCIPAL_KIND_NOT_PERMITTED'
    recordOperationRefusal({
      ...attempt,
      error,
      ...(target && !isCredentialKind ? { target } : {}),
    })
    throw error
  }
}

/**
 * {@link authorizeOrganizationOperation} for a caller attempting `operation`, not asking whether
 * they may: a refusal is recorded.
 */
export function authorizeOrganizationAttempt(
  principal: Principal,
  operation: OrganizationOperation,
  context: OrganizationAuthorizationContext
): Promise<OrganizationMembershipContext> {
  const target = { workspaceId: null, organizationId: context.organizationId }
  return withRefusalAudit({ principal, operation, target }, () =>
    authorizeOrganizationOperation(principal, operation, context)
  )
}
