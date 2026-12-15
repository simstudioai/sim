import type {
  OrganizationApiKeyScope,
  OrganizationDelegatedPrincipal,
  Principal,
} from '@sim/auth/principal'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import {
  assertContentDeliveryDeclaration,
  assertOperationCapability,
  assertOperationOAuthPolicy,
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
  readonly principalKinds: readonly OrganizationPrincipal['kind'][]
  readonly delegationAudience?: string
  readonly delegatedServices?: readonly OrganizationDelegatedPrincipal['serviceId'][]
  /**
   * The scope an organization API key needs for this operation. Required exactly
   * when `principalKinds` admits `organization_api_key`, the way `oauthScope` is
   * for OAuth: an operation opts in to organization keys one at a time.
   */
  readonly organizationApiKeyScope?: OrganizationApiKeyScope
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
  if (
    operation.principalKinds.includes('organization_api_key') !==
    Boolean(operation.organizationApiKeyScope)
  ) {
    throw new Error(
      `Operation ${operation.id} must declare an organization API key scope exactly when it admits organization API keys`
    )
  }
  assertOperationOAuthPolicy(operation)
  assertContentDeliveryDeclaration(operation, operation.delegatedServices ?? [])
  Object.freeze(operation.principalKinds)
  return Object.freeze(operation)
}
