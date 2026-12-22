import type { OrganizationDelegatedPrincipal, Principal } from '@sim/auth/principal'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import {
  assertContentDeliveryDeclaration,
  assertOperationCapability,
  assertOperationOAuthPolicy,
  assertOperationOrganizationApiKeyPolicy,
} from '@/lib/core/application/operation'

type OrganizationPrincipal = Extract<
  Principal,
  {
    kind:
      | 'session'
      | 'personal_api_key'
      | 'oauth_access_token'
      | 'organization_delegated'
      | 'organization_api_key'
  }
>

export interface OrganizationOperation extends ApplicationOperation {
  readonly minimumRole: 'member' | 'admin'
  /**
   * Set where a Search-only member has no part in the operation: they are refused whatever their
   * permission group allows. Absent, a Search-only member is a member like any other.
   */
  readonly requiresSeat?: true
  readonly principalKinds: readonly OrganizationPrincipal['kind'][]
  readonly delegationAudience?: string
  readonly delegatedServices?: readonly OrganizationDelegatedPrincipal['serviceId'][]
}

/** Organization authority never borrows a workspace grant or a workspace API key. */
export function defineOrganizationOperation<const O extends OrganizationOperation>(
  operation: O
): O {
  if (
    !operation.principalKinds.length ||
    new Set(operation.principalKinds).size !== operation.principalKinds.length
  ) {
    throw new Error(`Operation ${operation.id} requires distinct allowed principal kinds`)
  }
  if (
    operation.principalKinds.includes('organization_delegated') !==
    Boolean(operation.delegationAudience)
  ) {
    throw new Error(
      `Operation ${operation.id} requires an explicit organization delegation audience`
    )
  }
  assertOperationCapability(operation)
  if (
    Boolean(operation.delegationAudience) !== Boolean(operation.delegatedServices?.length) ||
    new Set(operation.delegatedServices).size !== (operation.delegatedServices?.length ?? 0)
  ) {
    throw new Error(`Operation ${operation.id} requires distinct organization delegated services`)
  }
  if (operation.delegatedServices) Object.freeze(operation.delegatedServices)
  assertOperationOrganizationApiKeyPolicy(operation)
  assertOperationOAuthPolicy(operation)
  assertContentDeliveryDeclaration(operation, operation.delegatedServices ?? [])
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}
