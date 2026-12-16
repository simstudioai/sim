import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { requireAllowedOrganizationPrincipal } from '@/lib/core/application/organization-authorization'
import { requireAllowedWorkspacePrincipal } from '@/lib/core/application/workspace-authorization'
import type {
  AccessRequestOperation,
  AccessRequestPrincipal,
} from '@/ee/access-requests/lib/application/operations'

/**
 * Runs before the request scope is derived. Organization-delegated Chat only ever reaches review,
 * so it is checked against the organization policy; every other caller against the workspace one.
 */
export function requireAccessRequestPrincipal(
  principal: Principal,
  operation: AccessRequestOperation
): asserts principal is AccessRequestPrincipal {
  if (principal.kind === 'organization_delegated') {
    requireAllowedOrganizationPrincipal(principal, operation.organizationOperation)
  } else {
    requireAllowedWorkspacePrincipal(principal, operation)
  }
}

/**
 * Who is acting on access requests or workspace membership: a person, or an organization API key,
 * which acts for no one and is named by its id and name.
 */
export type AccessRequestActor =
  | { kind: 'user'; userId: string }
  | { kind: 'organization_api_key'; organizationId: string; keyId: string; keyName: string }

/** The acting person, or null for an organization API key. */
export function actingUserId(actor: AccessRequestActor): string | null {
  return actor.kind === 'user' ? actor.userId : null
}

export function resolveActor(principal: Principal): AccessRequestActor {
  return principal.kind === 'organization_api_key'
    ? {
        kind: 'organization_api_key',
        organizationId: principal.organizationId,
        keyId: principal.keyId,
        keyName: principal.keyName,
      }
    : { kind: 'user', userId: requirePrincipalSubjectUserId(principal) }
}
