import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  requirePrincipalSubjectUserId,
  resolvePrincipalSubjectUserId,
  type SessionPrincipal,
} from '@sim/auth/principal'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { requireOrdinaryCredentialType } from '@/lib/credentials/access'
import { credentialDelegationPolicy } from '@/lib/credentials/application/authorization'
import {
  defineAuthorizedCredentialUseCase,
  requireManageableCredentialType,
} from '@/lib/credentials/application/authorized-credential-use-case'
import { defineAuthorizedCredentialUserUseCase } from '@/lib/credentials/application/authorized-user-use-case'
import { resolveCredentialApplicationContext } from '@/lib/credentials/application/context'
import {
  credentialOperations,
  credentialUserOperations,
} from '@/lib/credentials/application/operations'
import {
  addCredentialMembers,
  type CredentialMemberGrant,
  type CredentialMemberPageInput,
  leaveCredentialMembership,
  listCredentialMembers,
  listCredentialMembershipsForUser,
  listCredentialMembersPage,
  removeCredentialMember,
  setCredentialMembers,
  upsertCredentialMember,
} from '@/lib/credentials/members'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { captureServerEvent } from '@/lib/posthog/server'
import { canViewInheritedAdmins } from '@/lib/workspaces/permissions/viewer'

interface CredentialMemberResourceInput {
  credentialId: string
  assertedWorkspaceId?: string
}

export const listCredentialMembersUseCase = defineAuthorizedWorkspaceUseCase({
  operation: credentialOperations.listMembers,
  resolveContext: ({
    input,
  }: {
    input: CredentialMemberResourceInput & Partial<CredentialMemberPageInput>
  }) => resolveCredentialApplicationContext(input),
  authorizationOptions: { delegation: credentialDelegationPolicy },
  async execute({ principal, input, context }) {
    requireManageableCredentialType(principal, context.credential)
    if (context.credential.type === 'personal_token') {
      if (context.credential.createdBy !== requirePrincipalSubjectUserId(principal))
        throw new OrchestrationError('not_found', 'Credential not found')
      return { members: [], nextCursorKeys: null }
    }
    const includeInheritedAdmins = await canViewInheritedAdmins(
      context.workspaceOrganizationId,
      resolvePrincipalSubjectUserId(principal)
    )
    if (input.limit !== undefined) {
      return listCredentialMembersPage(context, {
        limit: input.limit,
        sortBy: input.sortBy ?? 'email',
        sortOrder: input.sortOrder ?? 'asc',
        cursorKeys: input.cursorKeys,
        includeInheritedAdmins,
      })
    }
    return {
      members: await listCredentialMembers(context.credential, { includeInheritedAdmins }),
      nextCursorKeys: null,
    }
  },
})

export interface UpsertCredentialMemberInput extends CredentialMemberResourceInput {
  userId: string
  role: 'admin' | 'member'
}

export const upsertCredentialMemberUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.upsertMember,
  resolveContext: ({ input }: { input: UpsertCredentialMemberInput }) =>
    resolveCredentialApplicationContext(input),
  async execute({ principal, input, context }) {
    requireManageableCredentialType(principal, context.credential)
    const result = await upsertCredentialMember({
      credential: context.credential,
      actorUserId: requirePrincipalSubjectUserId(principal),
      targetUserId: input.userId,
      role: input.role,
    })
    return { ...result, targetUserId: input.userId, role: input.role }
  },
  projectAudit: ({ context, result }) => ({
    action: result.created
      ? AuditAction.CREDENTIAL_MEMBER_ADDED
      : AuditAction.CREDENTIAL_MEMBER_ROLE_CHANGED,
    resourceType: AuditResourceType.CREDENTIAL,
    resourceId: context.credential.id,
    description: result.created
      ? `Shared credential with member as "${result.role}"`
      : `Changed credential member role to "${result.role}"`,
    metadata: {
      targetUserId: result.targetUserId,
      ...(result.created
        ? { role: result.role }
        : { fromRole: result.previousRole, toRole: result.role }),
    },
  }),
  afterSuccess: ({ principal, context, result }) => {
    if (!result.created) return
    captureServerEvent(requirePrincipalSubjectUserId(principal), 'credential_shared', {
      credential_type: requireOrdinaryCredentialType(context.credential.type),
      role: result.role,
      workspace_id: context.workspaceId,
    })
  },
})

export interface AddCredentialMembersInput extends CredentialMemberResourceInput {
  userIds: readonly string[]
  role: 'admin' | 'member'
}

/**
 * Grants several workspace members one role on a shared credential in a single change, as the Add
 * people dialog proposes them. Each person is refused or granted on their own and the result says
 * which, so a partial failure is reported by the server rather than pieced together by the client.
 */
export const addCredentialMembersUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.addMembers,
  resolveContext: ({ input }: { input: AddCredentialMembersInput }) =>
    resolveCredentialApplicationContext(input),
  async execute({ principal, input, context }) {
    requireManageableCredentialType(principal, context.credential)
    const result = await addCredentialMembers({
      credential: context.credential,
      actorUserId: requirePrincipalSubjectUserId(principal),
      userIds: input.userIds,
      role: input.role,
    })
    return { ...result, role: input.role }
  },
  projectAudit: ({ context, result }) =>
    result.added.length || result.roleChanged.length
      ? {
          action: AuditAction.CREDENTIAL_MEMBERS_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL,
          resourceId: context.credential.id,
          description: 'Changed credential access',
          metadata: {
            added: result.added.map((userId) => ({ userId, role: result.role })),
            roleChanged: result.roleChanged,
            removed: [],
          },
        }
      : [],
  afterSuccess: ({ principal, context, result }) => {
    for (let shared = 0; shared < result.added.length; shared++)
      captureServerEvent(requirePrincipalSubjectUserId(principal), 'credential_shared', {
        credential_type: requireOrdinaryCredentialType(context.credential.type),
        role: result.role,
        workspace_id: context.workspaceId,
      })
  },
})

export interface SetCredentialMembersInput extends CredentialMemberResourceInput {
  /** Every explicit grant the credential should hold afterwards; anyone else's is revoked. */
  members: readonly CredentialMemberGrant[]
}

/**
 * Replaces a shared credential's explicit grants in one transaction, as the credential page's
 * access table proposes them: one invalid person applies nothing, and the change records one audit.
 */
export const setCredentialMembersUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.setMembers,
  resolveContext: ({ input }: { input: SetCredentialMembersInput }) =>
    resolveCredentialApplicationContext(input),
  async execute({ principal, input, context }) {
    requireManageableCredentialType(principal, context.credential)
    return setCredentialMembers({
      credential: context.credential,
      actorUserId: requirePrincipalSubjectUserId(principal),
      members: input.members,
    })
  },
  projectAudit: ({ context, result }) =>
    result.added.length || result.roleChanged.length || result.removed.length
      ? {
          action: AuditAction.CREDENTIAL_MEMBERS_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL,
          resourceId: context.credential.id,
          description: 'Changed credential access',
          metadata: {
            added: result.added,
            roleChanged: result.roleChanged,
            removed: result.removed,
          },
        }
      : [],
})

export interface RemoveCredentialMemberInput extends CredentialMemberResourceInput {
  userId: string
}

export const removeCredentialMemberUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.removeMember,
  resolveContext: ({ input }: { input: RemoveCredentialMemberInput }) =>
    resolveCredentialApplicationContext(input),
  async execute({ principal, input, context }) {
    requireManageableCredentialType(principal, context.credential)
    await removeCredentialMember({ credential: context.credential, targetUserId: input.userId })
    return { success: true as const, targetUserId: input.userId }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.CREDENTIAL_MEMBER_REMOVED,
    resourceType: AuditResourceType.CREDENTIAL,
    resourceId: context.credential.id,
    description: 'Removed credential member',
    metadata: { targetUserId: result.targetUserId },
  }),
  afterSuccess: ({ principal, context }) => {
    captureServerEvent(requirePrincipalSubjectUserId(principal), 'credential_unshared', {
      credential_type: requireOrdinaryCredentialType(context.credential.type),
      workspace_id: context.workspaceId,
    })
  },
})

/**
 * Every credential names a workspace (`credential.workspace_id` is NOT NULL), so
 * the rows this user-global listing returns are workspace resources reached
 * without naming a workspace. The endpoint's own gate resolves the caller's
 * organization default group, which is right for the *act* — it belongs to the
 * person, not to any one workspace — but it cannot answer per row.
 *
 * So each row is projected against the group governing **this same user** in the
 * workspace holding that credential. That is the person's own group, not a
 * bystander's: `credentials.list` withholds exactly these rows from them in that
 * workspace under `integrations.manage`, and a listing that names no workspace
 * must not be the way back to what the workspace-scoped listing hides.
 *
 * Only the projection. Leaving a membership stays ungoverned by the workspace
 * group on purpose: it revokes the caller's own access and grants nothing, so
 * gating it would strand a member inside a credential share they can no longer
 * see — the same reasoning that keeps pausing a knowledge connector available
 * after its type leaves the allowlist.
 *
 * The capability is read off the operation rather than spelled out here, so the
 * projection follows the declaration if it is ever renamed.
 */
export const listCredentialMembershipsUseCase = defineAuthorizedCredentialUserUseCase({
  operation: credentialUserOperations.listMemberships,
  async execute({ principal }) {
    const memberships = await listCredentialMembershipsForUser(principal.userId)
    const capability = credentialUserOperations.listMemberships.capability
    if (capability === 'none') return { memberships }
    const workspaceIds = [...new Set(memberships.map((membership) => membership.workspaceId))]
    const withheld = new Set<string>()
    await Promise.all(
      workspaceIds.map(async (workspaceId) => {
        if (await isWorkspaceCapabilityWithheld(principal.userId, workspaceId, capability)) {
          withheld.add(workspaceId)
        }
      })
    )
    return {
      memberships: memberships.filter((membership) => !withheld.has(membership.workspaceId)),
    }
  },
})

export interface LeaveCredentialMembershipInput {
  credentialId: string
}

export const leaveCredentialMembershipUseCase = defineAuthorizedCredentialUserUseCase({
  operation: credentialUserOperations.leaveMembership,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: LeaveCredentialMembershipInput
  }) {
    await leaveCredentialMembership({ userId: principal.userId, credentialId: input.credentialId })
    return { success: true as const }
  },
})
