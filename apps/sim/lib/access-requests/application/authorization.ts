import { db } from '@sim/db'
import { member, permissions, user, workspace } from '@sim/db/schema'
import {
  isOrgAdminRole,
  type PermissionType,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { and, eq, isNull } from 'drizzle-orm'
import {
  ACCESS_REQUEST_DELEGATION_AUDIENCE,
  type AccessRequestOperation,
  type AccessRequestPrincipal,
  fileForMemberOperation,
} from '@/lib/access-requests/application/operations'
import {
  type AccessRequestActor,
  actingUserId,
  requireAccessRequestPrincipal,
  resolveActor,
} from '@/lib/access-requests/application/principal'
import type { AccessRequestedFor } from '@/lib/access-requests/requested-for'
import type { AccessRequestScope } from '@/lib/access-requests/targets'
import { isAccountBlocked } from '@/lib/auth/ban'
import { authorizeOrganizationAuthority } from '@/lib/core/application/organization-authorization'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import {
  authorizeWorkspaceOperation,
  PrincipalKindAuthorizationError,
} from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'

interface AccessRequestScopeContext {
  organizationId: string | null
  workspaceId: string | null
}

/** The scope, and the membership in it of the member the request is for. */
export interface AccessRequestContext extends AccessRequestScopeContext {
  membershipId: string
  role: PermissionType
  /** Null for a workspace collaborator from outside the organization. */
  organizationMemberId: string | null
}

/**
 * Who acts and for whom: the subject is the member the request is for, who is the calling person
 * unless the input names another.
 */
export interface AccessRequestAuthorization {
  actor: AccessRequestActor
  subjectUserId: string
  context: AccessRequestContext
}

export interface AccessRequestAdministration {
  actor: AccessRequestActor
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

/**
 * A person's access in a scope. `organizationMemberId` is null for a workspace collaborator from
 * outside the organization.
 */
interface AccessRequestMembership {
  membershipId: string
  role: PermissionType
  organizationMemberId: string | null
}

/** Whether the person's account is usable, share-locked in a transaction so suspension waits. */
export async function hasActiveAccount(
  executor: DbOrTx,
  userId: string,
  forUpdate: boolean
): Promise<boolean> {
  const personQuery = executor
    .select({ suspendedAt: user.suspendedAt, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId))
  /** Shared account locks block suspension while allowing reciprocal external-member reviews. */
  const [person] = forUpdate ? await personQuery.for('share').limit(1) : await personQuery.limit(1)
  return person !== undefined && !isAccountBlocked(person)
}

/** The identity token of a person's place in the organization, whatever workspaces they are in. */
export function organizationMembershipId(organizationMemberId: string): string {
  return JSON.stringify([organizationMemberId, null])
}

/** Whether a requester's present membership is the one they filed with. */
export function isFiledMembership(
  request: { requestedFor: AccessRequestedFor; membershipId: string },
  membership: { membershipId: string; organizationMemberId: string | null }
): boolean {
  return request.requestedFor === 'requester_everywhere'
    ? membership.organizationMemberId !== null &&
        organizationMembershipId(membership.organizationMemberId) === request.membershipId
    : membership.membershipId === request.membershipId
}

/** Reinvitation produces a new identity token, even when the same user regains access. */
export async function loadAccessRequestMembership(
  executor: DbOrTx,
  userId: string,
  scope: AccessRequestScope,
  organizationId: string | null,
  forUpdate = false
): Promise<AccessRequestMembership | null> {
  if (!(await hasActiveAccount(executor, userId, forUpdate))) return null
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
      membershipId: organizationMembershipId(orgMember.id),
      role: isOrgAdminRole(orgMember.role) ? 'admin' : 'read',
      organizationMemberId: orgMember.id,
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
  return {
    membershipId: JSON.stringify([orgMember?.id ?? null, grant?.id ?? null]),
    role,
    organizationMemberId: orgMember?.id ?? null,
  }
}

async function loadCanonicalWorkspace(
  executor: DbOrTx,
  workspaceId: string,
  forUpdate: boolean,
  expectedOrganizationId: string | null | undefined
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
    (expectedOrganizationId !== undefined && row.organizationId !== expectedOrganizationId)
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
  actor: AccessRequestActor,
  claim: AccessRequestSubjectClaim | undefined,
  scope: AccessRequestScope,
  organizationId: string | null,
  executor: DbOrTx,
  forUpdate: boolean
): Promise<{ subjectUserId: string; membership: AccessRequestMembership }> {
  const actorUserId = actingUserId(actor)
  const subjectUserId = claim?.userId ?? actorUserId
  if (!subjectUserId) {
    if (!claim) throw new PrincipalKindAuthorizationError(principal.kind, 'access_requests.subject')
    throw new OrchestrationError(
      'validation',
      `${claim.field} is required with an organization API key`
    )
  }
  const onBehalf = subjectUserId !== actorUserId || Boolean(claim?.withContext)
  if (onBehalf) {
    if (!organizationId) throw new OrchestrationError('not_found', 'Access request scope not found')
    await authorizeOrganizationAuthority(
      principal,
      fileForMemberOperation,
      { organizationId },
      { executor, forUpdate }
    )
    // Filing for someone else holds the filer's account the way filing for yourself holds yours.
    if (actorUserId && !(await hasActiveAccount(executor, actorUserId, forUpdate)))
      throw new OrchestrationError('not_found', 'Access request scope not found')
  }
  const membership = await loadAccessRequestMembership(
    executor,
    subjectUserId,
    scope,
    organizationId,
    forUpdate
  )
  if (onBehalf && !membership?.organizationMemberId) {
    const field = claim?.field ?? 'requesterUserId'
    throw new OrchestrationError(
      'validation',
      `${field} is not a member of this ${membership ? 'organization' : scope.kind}`
    )
  }
  if (!membership) throw new OrchestrationError('not_found', 'Access request scope not found')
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
  const actor = resolveActor(principal)
  const canonicalWorkspace =
    scope.kind === 'workspace'
      ? await loadCanonicalWorkspace(
          executor,
          scope.workspaceId,
          forUpdate,
          expected?.context.organizationId
        )
      : null
  const organizationId = canonicalWorkspace
    ? canonicalWorkspace.organizationId
    : scope.kind === 'organization'
      ? scope.organizationId
      : null
  const { subjectUserId, membership } = await resolveAccessRequestSubject(
    principal,
    actor,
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
    actor,
    subjectUserId,
    context: {
      organizationId,
      workspaceId: scope.kind === 'workspace' ? scope.workspaceId : null,
      membershipId: membership.membershipId,
      role: membership.role,
      organizationMemberId: membership.organizationMemberId,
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
  if (scope.kind !== 'organization') throw new OrganizationAdminRequiredError()
  const actor = resolveActor(principal)
  const membership =
    actor.kind === 'user'
      ? await loadAccessRequestMembership(
          executor,
          actor.userId,
          scope,
          scope.organizationId,
          forUpdate
        )
      : null
  const actorMembershipId = membership?.membershipId ?? null
  if (
    (actor.kind === 'user' && !membership) ||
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
    actor,
    actorMembershipId,
    context: { organizationId: scope.organizationId, workspaceId: null },
  }
}
