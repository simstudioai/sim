import type { OrganizationApiKeyPrincipal, Principal } from '@sim/auth/principal'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * An organization API key reached something it may not: an operation that does
 * not admit organization keys, one outside its scopes, or another organization.
 *
 * A `not_found` rather than a `forbidden`, so every surface answers it as a
 * missing resource without a concealment wrapper of its own: a key's holder
 * learns nothing about what lies outside its grant.
 */
export class OrganizationApiKeyNotPermittedError extends OrchestrationError {
  constructor() {
    super('not_found', 'Not found')
    this.name = 'OrganizationApiKeyNotPermittedError'
  }
}

/** Whether `operation` opted in to organization API keys. */
export function admitsOrganizationApiKey(operation: ApplicationOperation): boolean {
  return Boolean(operation.organizationApiKeyScope)
}

/**
 * Refuses an organization key outside the operation's scope. Organization and
 * workspace operations share it: either opts in through `organizationApiKeyScope`.
 */
export function requireOrganizationApiKeyScope(
  principal: OrganizationApiKeyPrincipal,
  operation: ApplicationOperation
): void {
  const scope = operation.organizationApiKeyScope
  if (!scope || !principal.scopes.includes(scope)) throw new OrganizationApiKeyNotPermittedError()
}

/** Refuses an organization key on any surface whose operation does not admit one. */
export function refuseOrganizationApiKey(
  principal: Principal
): asserts principal is Exclude<Principal, OrganizationApiKeyPrincipal> {
  if (principal.kind === 'organization_api_key') throw new OrganizationApiKeyNotPermittedError()
}
