import {
  EXECUTOR_DELEGATION_TTL_MS,
  isUserCredentialPrincipal,
  type OAuthAccessTokenPrincipal,
  type OrganizationDelegatedPrincipal,
  type PersonalApiKeyPrincipal,
  type Principal,
} from '@sim/auth/principal'
import type { MemberSeatClass } from '@sim/db/schema'
import { isOrgAdminRole, isSearchOnlySeat } from '@sim/platform-authz/workspace'
import type { OrganizationRole } from '@/lib/api/contracts/primitives'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  requireOAuthOperationScope,
  usesSearchApi,
} from '@/lib/core/application/oauth-authorization'
import type { OperationDeclarableCapability } from '@/lib/core/application/operation'
import {
  OrganizationApiKeyNotPermittedError,
  requireOrganizationApiKeyScope,
} from '@/lib/core/application/organization-api-key-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  OrganizationAdminRequiredError,
  readOrganizationStanding,
} from '@/lib/core/application/organization-role'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { refuseCapability } from '@/lib/permission-groups/capabilities'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { assertOAuthClientAllowed } from '@/lib/permission-groups/oauth-client-access'
import {
  getUserPermissionConfigForOrganization,
  resolvePersonalKeyAccess,
} from '@/lib/permission-groups/resolve.server'

/**
 * The caller is not a member of the organization, or it does not exist: one answer for both, so it
 * never confirms an organization exists, while telling a caller signed in with the wrong account
 * what to change.
 */
export class OrganizationMembershipNotFoundError extends OrchestrationError {
  constructor() {
    super(
      'not_found',
      'Organization not found for this account or key. Sign in with an account that belongs to the organization, or use one of its keys.'
    )
  }
}

/** The caller's organization delegation is expired or out of scope, not the member's access. */
export class OrganizationDelegationAuthorizationError extends OrchestrationError {
  constructor() {
    super('forbidden', 'Organization delegation is no longer valid')
  }
}

/** The member is Search-only and the operation is not part of Sim Search; an admin can change that. */
class PlatformSeatRequiredError extends ForbiddenOperationError {
  constructor() {
    super(
      'PLATFORM_SEAT_REQUIRED',
      'Your access to this organization is Search-only. Ask an organization admin for Platform access.'
    )
    this.name = 'PlatformSeatRequiredError'
  }
}

/** The member may not use Search or the Assistant with an API key; an organization admin can grant it. */
class SearchApiNotGrantedError extends ForbiddenOperationError {
  constructor() {
    super(
      'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      'Your organization has not given you access to Search and the Assistant through API keys. Ask an organization admin.'
    )
    this.name = 'SearchApiNotGrantedError'
  }
}

export interface OrganizationAuthorizationContext {
  organizationId: string
}

export interface OrganizationMembershipContext extends OrganizationAuthorizationContext {
  userId: string
  role: OrganizationRole
  seatClass: MemberSeatClass
  /** Whether `userId` is the person acting, so their access grants count. */
  grants: boolean
}

/**
 * What an organization operation is authorized as: a member's id and role, or,
 * for an operation that admits organization API keys, just the organization the
 * key acts for. Every other use case keeps reading a member.
 */
export type OrganizationContextFor<O extends OrganizationOperation> =
  'organization_api_key' extends O['principalKinds'][number]
    ? OrganizationMembershipContext | OrganizationAuthorizationContext
    : OrganizationMembershipContext

export interface OrganizationAuthorizationOptions {
  executor?: DbOrTx
  forUpdate?: boolean
  /** Holds the membership row until commit, so a concurrent removal waits for this write. */
  forShare?: boolean
  /**
   * The operation is one a personal key reaches only with a Search or Assistant scope. Its holder
   * needs the organization's Search API grant, which stands in for the rule on personal keys: an
   * organization can turn those off for everyone and still approve a few people.
   */
  searchApi?: boolean
  /** Refuses a Search-only member, as {@link OrganizationOperation.requiresSeat} asks. */
  requiresSeat?: boolean
}

/** Rechecks routed organization membership; owning a workspace is irrelevant to this grant. */
export async function requireOrganizationMembership(
  principal: Principal,
  organizationId: string,
  minimumRole: 'member' | 'admin' = 'member',
  capability: OperationDeclarableCapability | 'none' = 'none',
  options: OrganizationAuthorizationOptions = {}
): Promise<OrganizationMembershipContext> {
  if (principal.kind !== 'session' && !isUserCredentialPrincipal(principal)) {
    throw new PrincipalKindAuthorizationError(principal.kind, 'organization.membership')
  }
  return requireOrganizationSubjectMembership(
    principal.userId,
    organizationId,
    minimumRole,
    capability,
    true,
    isUserCredentialPrincipal(principal) ? principal : undefined,
    options
  )
}

/**
 * Rechecks membership for a subject whose principal and delegation were already validated.
 * `grants` says whether the subject is the person acting, so their access grants count.
 */
export async function requireOrganizationSubjectMembership(
  userId: string,
  organizationId: string,
  minimumRole: 'member' | 'admin',
  capability: OperationDeclarableCapability | 'none',
  grants: boolean,
  userCredential?: PersonalApiKeyPrincipal | OAuthAccessTokenPrincipal,
  options: OrganizationAuthorizationOptions = {}
): Promise<OrganizationMembershipContext> {
  const standing = await readOrganizationStanding(userId, organizationId, {
    executor: options.executor,
    lock: options.forUpdate ? 'update' : options.forShare ? 'share' : undefined,
  })
  if (!standing) throw new OrganizationMembershipNotFoundError()
  const { role, seatClass } = standing
  if (minimumRole === 'admin' && !isOrgAdminRole(role)) throw new OrganizationAdminRequiredError()
  if (options.requiresSeat && isSearchOnlySeat(seatClass)) throw new PlatformSeatRequiredError()
  const searchApi =
    options.searchApi && userCredential?.kind === 'personal_api_key'
      ? await resolvePersonalKeyAccess(userId, organizationId, options.executor)
      : null
  const config = searchApi
    ? searchApi.config
    : capability === 'none' && !userCredential
      ? null
      : await getUserPermissionConfigForOrganization(
          organizationId,
          grants ? userId : null,
          options.executor
        )
  if (userCredential?.kind === 'personal_api_key') {
    if (searchApi) {
      if (!searchApi.searchApiGranted) throw new SearchApiNotGrantedError()
    } else if (capabilityDeniedBy('personal_api_key.use', config)) {
      refuseCapability('personal_api_key.use')
    }
  }
  if (userCredential?.kind === 'oauth_access_token') {
    /** permission-group-enforced: oauth_apps.use — organization reads recheck existing grants after membership. */
    if (capabilityDeniedBy('oauth_apps.use', config)) refuseCapability('oauth_apps.use')
    if (userCredential.clientId === SIM_CLI_CLIENT_ID && capabilityDeniedBy('cli.use', config))
      refuseCapability('cli.use')
    /** permission-group-enforced: oauth_apps.client — every request rechecks the app, so removing it ends existing grants. */
    await assertOAuthClientAllowed(config, userCredential.clientId, options.executor)
  }
  if (capability !== 'none' && capabilityDeniedBy(capability, config)) refuseCapability(capability)
  return { organizationId, userId, role, seatClass, grants }
}

/** Refuses a principal kind or OAuth grant the operation does not admit, before any lookup. */
export function requireAllowedOrganizationPrincipal(
  principal: Principal,
  operation: OrganizationOperation
): void {
  if (!operation.principalKinds.some((kind) => kind === principal.kind)) {
    if (principal.kind === 'organization_api_key') throw new OrganizationApiKeyNotPermittedError()
    throw new PrincipalKindAuthorizationError(principal.kind, operation.id)
  }
  if (principal.kind === 'organization_api_key') {
    requireOrganizationApiKeyScope(principal, operation)
    return
  }
  requireOAuthOperationScope(principal, operation)
}

/** Slack Search answers one event; a workflow delegation lives no longer than its executor grant. */
const SLACK_SEARCH_DELEGATION_MAX_TTL_MS = 60_000
/** Answers one request of the realtime relay, which asks again for the next. */
export const REALTIME_DELEGATION_MAX_TTL_MS = 60_000

function isOrganizationDelegationScopeValid(principal: OrganizationDelegatedPrincipal): boolean {
  const lifetime = principal.expiresAt.getTime() - principal.issuedAt.getTime()
  switch (principal.serviceId) {
    case 'copilot':
      return Boolean(principal.resourceScope.chatId)
    case 'slack-search':
      return (
        lifetime <= SLACK_SEARCH_DELEGATION_MAX_TTL_MS &&
        Boolean(principal.resourceScope.installationId && principal.resourceScope.eventId)
      )
    case 'executor':
      return (
        lifetime <= EXECUTOR_DELEGATION_TTL_MS &&
        Boolean(principal.resourceScope.workflowId && principal.resourceScope.workspaceId)
      )
    case 'realtime':
      return (
        lifetime <= REALTIME_DELEGATION_MAX_TTL_MS &&
        Boolean(principal.resourceScope.meetingId && principal.resourceScope.connectionId)
      )
  }
}

/**
 * Authorizes a member, or an organization delegation acting for one. An
 * organization API key is refused here: an operation that admits keys is
 * authorized through {@link authorizeOrganizationAuthority}, whose result says
 * whether a member or the key is acting.
 */
export async function authorizeOrganizationOperation(
  principal: Principal,
  operation: OrganizationOperation,
  context: OrganizationAuthorizationContext,
  options: OrganizationAuthorizationOptions = {}
): Promise<OrganizationMembershipContext> {
  if (principal.kind === 'organization_api_key') throw new OrganizationApiKeyNotPermittedError()
  return authorizeOrganizationMember(principal, operation, context, options)
}

/** Authorizes a member or, for an operation that admits it, an organization API key. */
export async function authorizeOrganizationAuthority(
  principal: Principal,
  operation: OrganizationOperation,
  context: OrganizationAuthorizationContext,
  options: OrganizationAuthorizationOptions = {}
): Promise<OrganizationMembershipContext | OrganizationAuthorizationContext> {
  if (principal.kind === 'organization_api_key') {
    requireAllowedOrganizationPrincipal(principal, operation)
    if (principal.organizationId !== context.organizationId) {
      throw new OrganizationApiKeyNotPermittedError()
    }
    return { organizationId: context.organizationId }
  }
  return authorizeOrganizationMember(principal, operation, context, options)
}

async function authorizeOrganizationMember(
  principal: Principal,
  operation: OrganizationOperation,
  context: OrganizationAuthorizationContext,
  options: OrganizationAuthorizationOptions
): Promise<OrganizationMembershipContext> {
  requireAllowedOrganizationPrincipal(principal, operation)
  const requiresSeat = operation.requiresSeat ?? false
  if (principal.kind === 'organization_delegated') {
    const now = Date.now()
    if (
      principal.organizationId !== context.organizationId ||
      principal.audience !== operation.delegationAudience ||
      !operation.delegatedServices?.includes(principal.serviceId) ||
      !Number.isFinite(principal.issuedAt.getTime()) ||
      !Number.isFinite(principal.expiresAt.getTime()) ||
      principal.issuedAt.getTime() > now ||
      principal.expiresAt.getTime() <= now ||
      !isOrganizationDelegationScopeValid(principal)
    ) {
      throw new OrganizationDelegationAuthorizationError()
    }
    return requireOrganizationSubjectMembership(
      principal.subjectUserId,
      context.organizationId,
      operation.minimumRole,
      operation.capability,
      principalHoldsGrants(principal, principal.subjectUserId),
      undefined,
      { ...options, requiresSeat }
    )
  }
  return requireOrganizationMembership(
    principal,
    context.organizationId,
    operation.minimumRole,
    operation.capability,
    { ...options, requiresSeat, searchApi: usesSearchApi(operation) }
  )
}
