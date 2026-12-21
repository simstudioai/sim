import type { Principal } from '@sim/auth/principal'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { requireOAuthOperationScope } from '@/lib/core/application/oauth-authorization'
import {
  authorizeOrganizationOperation,
  OrganizationMembershipNotFoundError,
} from '@/lib/core/application/organization-authorization'
import { recordOperationRefusal, type RefusalTarget } from '@/lib/core/application/refusal-audit'
import {
  authorizeWorkspaceOperation,
  InsufficientWorkspacePermissionsError,
  NoWorkspaceAccessError,
  PrincipalKindAuthorizationError,
} from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  invitationAuthorityOperations,
  invitationOperations,
} from '@/lib/invitations/application/operations'
import { getInvitationById, type InvitationWithGrants } from '@/lib/invitations/core'
import { loadWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

export interface InvitationMutationInput {
  invitationId: string
  assertedOrganizationId?: string
  workspaceId?: string
}

type InvitationMutationPrincipal = Extract<
  Principal,
  { kind: 'session' | 'personal_api_key' | 'oauth_access_token' }
>

/** The caller, once its kind of credential and the scopes it was granted admit it. */
async function requireInvitationPrincipal(
  principal: Principal,
  operation: (typeof invitationOperations)['resend' | 'revoke']
): Promise<InvitationMutationPrincipal> {
  if (
    principal.kind !== 'session' &&
    principal.kind !== 'personal_api_key' &&
    principal.kind !== 'oauth_access_token'
  )
    throw new PrincipalKindAuthorizationError(principal.kind, operation.id)
  requireOAuthOperationScope(principal, operation)
  return principal
}

/** Public credentials administer an asserted organization; internal sessions retain workspace authority. */
export async function authorizeInvitationMutation(
  caller: Principal,
  input: InvitationMutationInput,
  action: 'resend' | 'revoke'
) {
  const operation = invitationOperations[action]
  const principal = await withRefusalAudit({ principal: caller, operation }, () =>
    requireInvitationPrincipal(caller, operation)
  )
  if (principal.kind !== 'session' && !input.assertedOrganizationId)
    throw new Error('Credential invitation administration requires an asserted organization')
  const invitation = await getInvitationById(input.invitationId)
  if (
    !invitation ||
    (input.assertedOrganizationId !== undefined &&
      invitation.organizationId !== input.assertedOrganizationId)
  )
    throw new OrchestrationError('not_found', 'Invitation not found')
  const actorUserId = await requireInvitationAuthority(principal, input, action, invitation)
  return { invitation, actorUserId }
}

/**
 * The caller's user id, once the invitation's organization or its workspaces admit them. A refusal
 * by its workspaces is recorded as the first one gave it, for the organization that workspace is in
 * now: the workspace may have moved since the invitation was sent.
 */
async function requireInvitationAuthority(
  principal: InvitationMutationPrincipal,
  input: InvitationMutationInput,
  action: 'resend' | 'revoke',
  invitation: InvitationWithGrants
): Promise<string> {
  const operation = invitationOperations[action]
  const organizationTarget = { workspaceId: null, organizationId: invitation.organizationId }
  if (invitation.organizationId) {
    try {
      await authorizeOrganizationOperation(principal, invitationAuthorityOperations.organization, {
        organizationId: invitation.organizationId,
      })
      return principal.userId
    } catch (error) {
      if (
        input.assertedOrganizationId !== undefined ||
        !(
          error instanceof OrganizationMembershipNotFoundError ||
          (error instanceof ForbiddenOperationError &&
            error.detailCode === 'ORGANIZATION_ADMIN_REQUIRED')
        )
      ) {
        recordOperationRefusal({ error, principal, operation, target: organizationTarget })
        throw error
      }
    }
  }
  if (principal.kind !== 'session')
    throw new Error('Workspace invitation authority requires a session')
  const grants = input.workspaceId
    ? invitation.grants.filter((grant) => grant.workspaceId === input.workspaceId)
    : invitation.grants
  let authorized = 0
  let workspaceRefusal: { error: unknown; target: RefusalTarget } | undefined
  for (const grant of grants) {
    const context = await loadWorkspaceApplicationContext(grant.workspaceId, {
      includeArchived: true,
    })
    if (!context) continue
    try {
      await authorizeWorkspaceOperation(principal, invitationAuthorityOperations.workspace, context)
      authorized++
      if (action === 'resend') break
    } catch (error) {
      const target = {
        workspaceId: context.workspaceId,
        organizationId: context.workspaceOrganizationId,
      }
      if (!(
        error instanceof InsufficientWorkspacePermissionsError ||
        error instanceof NoWorkspaceAccessError
      )) {
        recordOperationRefusal({ error, principal, operation, target })
        throw error
      }
      workspaceRefusal ??= { error, target }
    }
  }
  if (authorized === 0 || (action === 'revoke' && authorized !== grants.length)) {
    const error = new ForbiddenOperationError(
      'INSUFFICIENT_WORKSPACE_ROLE',
      input.workspaceId
        ? 'You need admin permissions on that workspace to revoke its invitation'
        : action === 'revoke' && invitation.grants.length > 1
          ? 'This invitation spans several workspaces. Revoke it from a workspace you administer, or ask an organization admin.'
          : `Only an organization or workspace admin can ${action === 'resend' ? 'resend' : 'cancel'} this invitation`
    )
    recordOperationRefusal({
      principal,
      operation,
      ...(workspaceRefusal ?? { error, target: organizationTarget }),
    })
    throw error
  }
  return principal.userId
}
