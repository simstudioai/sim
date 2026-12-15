import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, permissions, user, workspace } from '@sim/db/schema'
import {
  isOrgAdminRole,
  type PermissionType,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { and, eq, isNull } from 'drizzle-orm'
import { isAccountBlocked } from '@/lib/auth/ban'
import { authorizeOrganizationAuthority } from '@/lib/core/application/organization-authorization'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import {
  authorizeWorkspaceOperation,
  PrincipalKindAuthorizationError,
} from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import {
  ACCESS_REQUEST_DELEGATION_AUDIENCE,
  type AccessRequestOperation,
  type AccessRequestPrincipal,
  fileForMemberOperation,
} from '@/ee/access-requests/lib/application/operations'
import { requireAccessRequestPrincipal } from '@/ee/access-requests/lib/application/principal'
import type { AccessRequestScope } from '@/ee/access-requests/lib/targets'

interface AccessRequestScopeContext {
  organizationId: string | null
  workspaceId: string | null
}

/** The scope, and the membership in it of the member the request is for. */
export interface AccessRequestContext extends AccessRequestScopeContext {
  membershipId: string
  role: PermissionType
}

/**
 * Who acts and for whom. The actor is the calling person, or null for an organization API key;
 * the subject is the member the request is for, who is the actor unless the input names another.
 */
export interface AccessRequestAuthorization {
  actorUserId: string | null
  subjectUserId: string
  context: AccessRequestContext
}

export interface AccessRequestAdministration {
  actorUserId: string | null
  /** The acting person's membership, so a removal and re-invitation mid-operation reads as missing. */
  actorMembershipId: string | null
  context: AccessRequestScopeContext
}

/** The member an input names, and whether it records the filer's request context. */
export interface AccessRequestSubjectClaim {
  field: 'forUserId' | 'requesterUserId'
  userId: string | undefined
  withContext?: boolean
}

/** Reinvitation produces a new identity token, even when the same user regains access. */
export async function loadAccessRequestMembership(
  executor: DbOrTx,
  userId: string,
  scope: AccessRequestScope,
  organizationId: string | null,
  forUpdate = false
): Promise<{ membershipId: string; role: PermissionType } | null> {
  const personQuery = executor
    .select({ suspendedAt: user.suspendedAt, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId))
  /** Shared account locks block suspension while allowing reciprocal external-member reviews. */
  const [person] = forUpdate ? await personQuery.for('share').limit(1) : await personQuery.limit(1)
  if (!person || isAccountBlocked(person)) return null
  const orgMember = organizationId
    ? await (async () => {
        const query = executor
          .select({ id: member.id, role: member.role })
          .from(member)
          .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
        const [row] = forUpdate ? await query.for('update').limit(1) : await query.limit(1)
        return row
      })()
    : undefined
  if (orgMember && !['member', 'admin', 'owner'].includes(orgMember.role)) return null
  if (scope.kind === 'organization') {
    if (!orgMember) return null
    return {
      membershipId: JSON.stringify([orgMember.id, null]),
      role: isOrgAdminRole(orgMember.role) ? 'admin' : 'read',
    }
  }
  const grantQuery = executor
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.userId, userId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, scope.workspaceId)
      )
    )
  const [grant] = forUpdate ? await grantQuery.for('update').limit(1) : await grantQuery.limit(1)
  const role = await resolveEffectiveWorkspacePermission(
    userId,
    scope.workspaceId,
    organizationId,
    executor,
    { forUpdate }
  )
  if (!role) return null
  return { membershipId: JSON.stringify([orgMember?.id ?? null, grant?.id ?? null]), role }
}

/** The calling person, or null for an organization API key, which acts for no one. */
function resolveActorUserId(principal: AccessRequestPrincipal): string | null {
  return principal.kind === 'organization_api_key' ? null : requirePrincipalSubjectUserId(principal)
}

async function loadCanonicalWorkspace(
  executor: DbOrTx,
  workspaceId: string,
  forUpdate: boolean,
  requiredOrganizationId: string | null | undefined
) {
  const query = executor
    .select({
      id: workspace.id,
      organizationId: workspace.organizationId,
      allowPersonalApiKeys: workspace.allowPersonalApiKeys,
    })
    .from(workspace)
    .where(and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt)))
  const [row] = forUpdate ? await query.for('update').limit(1) : await query.limit(1)
  if (
    !row ||
    (requiredOrganizationId !== undefined && row.organizationId !== requiredOrganizationId)
  ) {
    throw new OrchestrationError('not_found', 'Workspace not found')
  }
  return row
}

/**
 * The member a request is for, and their membership in its scope. A caller acting for themselves
 * is concealed as a missing scope when they have none. Naming another member, filing as an
 * organization key, or recording request context takes the organization's authority over its
 * members, after which an unknown member is the caller's mistake rather than a secret.
 */
async function resolveAccessRequestSubject(
  principal: AccessRequestPrincipal,
  actorUserId: string | null,
  claim: AccessRequestSubjectClaim | undefined,
  scope: AccessRequestScope,
  organizationId: string | null,
  executor: DbOrTx,
  forUpdate: boolean
): Promise<{ subjectUserId: string; membership: { membershipId: string; role: PermissionType } }> {
  const subjectUserId = claim?.userId ?? actorUserId
  if (!subjectUserId) {
    if (!claim) throw new PrincipalKindAuthorizationError(principal.kind, 'access_requests.subject')
    throw new OrchestrationError(
      'validation',
      `${claim.field} is required with an organization API key`
    )
  }
  if (subjectUserId === actorUserId && !claim?.withContext) {
    const membership = await loadAccessRequestMembership(
      executor,
      subjectUserId,
      scope,
      organizationId,
      forUpdate
    )
    if (!membership) throw new OrchestrationError('not_found', 'Access request scope not found')
    return { subjectUserId, membership }
  }
  if (!organizationId) throw new OrchestrationError('not_found', 'Access request scope not found')
  await authorizeOrganizationAuthority(
    principal,
    fileForMemberOperation,
    { organizationId },
    { executor, forUpdate }
  )
  const field = claim?.field ?? 'requesterUserId'
  if (!(await readOrganizationRole(subjectUserId, organizationId, { executor }))) {
    throw new OrchestrationError('validation', `${field} is not a member of this organization`)
  }
  const membership = await loadAccessRequestMembership(
    executor,
    subjectUserId,
    scope,
    organizationId,
    forUpdate
  )
  if (!membership) {
    throw new OrchestrationError('validation', `${field} is not a member of this ${scope.kind}`)
  }
  return { subjectUserId, membership }
}

/**
 * Canonical scope, the caller's authority over it, and the current membership of the member the
 * request is for, loaded together on the transaction's connection. `expected` is the authorization
 * taken before the transaction: a changed workspace organization or membership reads as missing.
 */
export async function authorizeAccessRequestScope(
  principal: AccessRequestPrincipal,
  operation: AccessRequestOperation,
  scope: AccessRequestScope,
  claim?: AccessRequestSubjectClaim,
  executor: DbOrTx = db,
  forUpdate = false,
  expected?: AccessRequestAuthorization
): Promise<AccessRequestAuthorization> {
  requireAccessRequestPrincipal(principal, operation)
  if (principal.kind === 'delegated' && scope.kind !== 'workspace') {
    throw new PrincipalKindAuthorizationError(principal.kind, operation.id)
  }
  const actorUserId = resolveActorUserId(principal)
  const canonicalWorkspace =
    scope.kind === 'workspace'
      ? await loadCanonicalWorkspace(
          executor,
          scope.workspaceId,
          forUpdate,
          /** An organization key sees only its own organization's workspaces, like a missing one. */
          expected
            ? expected.context.organizationId
            : principal.kind === 'organization_api_key'
              ? principal.organizationId
              : undefined
        )
      : null
  const organizationId = canonicalWorkspace
    ? canonicalWorkspace.organizationId
    : scope.kind === 'organization'
      ? scope.organizationId
      : null
  const { subjectUserId, membership } = await resolveAccessRequestSubject(
    principal,
    actorUserId,
    claim,
    scope,
    organizationId,
    executor,
    forUpdate
  )
  if (expected && membership.membershipId !== expected.context.membershipId) {
    throw new OrchestrationError('not_found', 'Access request scope not found')
  }
  if (canonicalWorkspace) {
    await authorizeWorkspaceOperation(
      principal,
      operation,
      {
        workspaceId: canonicalWorkspace.id,
        workspaceOrganizationId: canonicalWorkspace.organizationId,
        allowPersonalApiKeys: canonicalWorkspace.allowPersonalApiKeys,
      },
      {
        executor,
        forUpdate,
        delegation: { audience: ACCESS_REQUEST_DELEGATION_AUDIENCE, isWithinScope: () => true },
      }
    )
  } else if (scope.kind === 'organization') {
    await authorizeOrganizationAuthority(
      principal,
      operation.organizationOperation,
      { organizationId: scope.organizationId },
      { executor, forUpdate }
    )
  }
  return {
    actorUserId,
    subjectUserId,
    context: {
      organizationId,
      workspaceId: scope.kind === 'workspace' ? scope.workspaceId : null,
      ...membership,
    },
  }
}

/**
 * An organization's request queue and settings: its owners and admins, Chat acting for one, or a
 * key the operation admits. A person with no current membership is concealed as a missing scope.
 */
export async function authorizeAccessRequestAdministration(
  principal: AccessRequestPrincipal,
  operation: AccessRequestOperation,
  scope: AccessRequestScope,
  executor: DbOrTx = db,
  forUpdate = false,
  expected?: AccessRequestAdministration
): Promise<AccessRequestAdministration> {
  requireAccessRequestPrincipal(principal, operation)
  if (scope.kind !== 'organization') {
    throw new OrchestrationError('forbidden', 'Organization administrator access is required')
  }
  const actorUserId = resolveActorUserId(principal)
  const membership = actorUserId
    ? await loadAccessRequestMembership(
        executor,
        actorUserId,
        scope,
        scope.organizationId,
        forUpdate
      )
    : null
  const actorMembershipId = membership?.membershipId ?? null
  if (
    (actorUserId && !membership) ||
    (expected && actorMembershipId !== expected.actorMembershipId)
  ) {
    throw new OrchestrationError('not_found', 'Access request scope not found')
  }
  await authorizeOrganizationAuthority(
    principal,
    operation.organizationOperation,
    { organizationId: scope.organizationId },
    { executor, forUpdate }
  )
  return {
    actorUserId,
    actorMembershipId,
    context: { organizationId: scope.organizationId, workspaceId: null },
  }
}
