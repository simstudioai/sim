import { type ForbiddenDetailCode, ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrganizationApiKeyNotPermittedError } from '@/lib/core/application/organization-api-key-authorization'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import {
  DelegatedWorkspaceAuthorizationError,
  NoWorkspaceAccessError,
  WorkspaceApiKeyScopeAuthorizationError,
} from '@/lib/core/application/workspace-authorization'
import type { OrchestrationError } from '@/lib/core/orchestration/types'

/** Refused for having no reach into the target at all, which most surfaces answer as a 404. */
export function hasNoReach(error: OrchestrationError): boolean {
  return (
    error instanceof NoWorkspaceAccessError ||
    error instanceof WorkspaceApiKeyScopeAuthorizationError ||
    error instanceof DelegatedWorkspaceAuthorizationError ||
    error instanceof OrganizationMembershipNotFoundError ||
    error instanceof OrganizationApiKeyNotPermittedError
  )
}

/** A refusal's cause in the closed vocabulary logs and audit rows use. */
export type RefusalReason = ForbiddenDetailCode | 'NO_ACCESS' | 'FORBIDDEN'

/**
 * Why authorization refused a caller, in a closed vocabulary safe for logs and audit rows: its
 * detail code when it names one, `NO_ACCESS` when the caller has no reach into the target, and
 * `FORBIDDEN` for any other refusal. `NO_ACCESS` never goes on the wire, where it would confirm
 * to an outsider that the target exists.
 */
export function refusalReason(error: OrchestrationError): RefusalReason {
  if (error instanceof ForbiddenOperationError) return error.detailCode
  return hasNoReach(error) ? 'NO_ACCESS' : 'FORBIDDEN'
}

/** Authorization refused the caller: a plain `forbidden`, or no reach into the target at all. */
export function isRefusalError(error: OrchestrationError): boolean {
  return error.code === 'forbidden' || hasNoReach(error)
}
