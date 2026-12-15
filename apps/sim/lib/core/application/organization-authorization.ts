import {
  EXECUTOR_DELEGATION_TTL_MS,
  isUserCredentialPrincipal,
  type OAuthAccessTokenPrincipal,
  type OrganizationDelegatedPrincipal,
  type PersonalApiKeyPrincipal,
  type Principal,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { member } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq } from 'drizzle-orm'
import type { OrganizationRole } from '@/lib/api/contracts/primitives'
import { organizationRoleSchema } from '@/lib/api/contracts/primitives'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { requireOAuthOperationScope } from '@/lib/core/application/oauth-authorization'
import type { OperationDeclarableCapability } from '@/lib/core/application/operation'
import {
  OrganizationApiKeyNotPermittedError,
  requireOrganizationApiKeyScope,
} from '@/lib/core/application/organization-api-key-authorization'
import type { OrganizationOperation } from '@/lib/core/application/organization-operation'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { refuseCapability } from '@/lib/permission-groups/capabilities'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import { assertOAuthClientAllowed } from '@/lib/permission-groups/oauth-client-access'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

export class OrganizationMembershipNotFoundError extends OrchestrationError {
  constructor() {
    super('not_found', 'Organization not found')
  }
}

/** The caller's organization delegation is expired or out of scope, not the member's access. */
export class OrganizationDelegationAuthorizationError extends OrchestrationError {
  constructor() {
    super('forbidden', 'Organization delegation is no longer valid')
  }
}

export interface OrganizationAuthorizationContext {
  organizationId: string
}

export interface OrganizationMembershipContext extends OrganizationAuthorizationContext {
  userId: string
  role: OrganizationRole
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
    isUserCredentialPrincipal(principal) ? principal : undefined,
    options
  )
}

/** Rechecks membership for a subject whose principal and delegation were already validated. */
export async function requireOrganizationSubjectMembership(
  userId: string,
  organizationId: string,
  minimumRole: 'member' | 'admin',
  capability: OperationDeclarableCapability | 'none',
  userCredential?: PersonalApiKeyPrincipal | OAuthAccessTokenPrincipal,
  options: OrganizationAuthorizationOptions = {}
): Promise<OrganizationMembershipContext> {
  const query = (options.executor ?? db)
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
  const [membership] = options.forUpdate
    ? await query.for('update').limit(1)
    : options.forShare
      ? await query.for('share').limit(1)
      : await query.limit(1)
  const parsedRole = organizationRoleSchema.safeParse(membership?.role)
  if (!parsedRole.success) throw new OrganizationMembershipNotFoundError()
  if (minimumRole === 'admin' && !isOrgAdminRole(parsedRole.data)) {
    throw new ForbiddenOperationError(
      'ORGANIZATION_ADMIN_REQUIRED',
      'Organization administrator access is required'
    )
  }
  const config =
    capability === 'none' && !userCredential
      ? null
      : options.executor
        ? await getUserPermissionConfigForOrganization(organizationId, options.executor)
        : await getUserPermissionConfigForOrganization(organizationId)
  if (
    userCredential?.kind === 'personal_api_key' &&
    capabilityDeniedBy('personal_api_key.use', config)
  )
    refuseCapability('personal_api_key.use')
  if (userCredential?.kind === 'oauth_access_token') {
    /** permission-group-enforced: oauth_apps.use — organization reads recheck existing grants after membership. */
    if (capabilityDeniedBy('oauth_apps.use', config)) refuseCapability('oauth_apps.use')
    if (userCredential.clientId === SIM_CLI_CLIENT_ID && capabilityDeniedBy('cli.use', config))
      refuseCapability('cli.use')
    /** permission-group-enforced: oauth_apps.client — every request rechecks the app, so removing it ends existing grants. */
    await assertOAuthClientAllowed(config, userCredential.clientId, options.executor)
  }
  if (capability !== 'none' && capabilityDeniedBy(capability, config)) refuseCapability(capability)
  return { organizationId, userId, role: parsedRole.data }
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
      undefined,
      options
    )
  }
  return requireOrganizationMembership(
    principal,
    context.organizationId,
    operation.minimumRole,
    operation.capability,
    options
  )
}
