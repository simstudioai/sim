import { AuditAction, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import type { V2RequestContext } from '@/lib/api/contracts/v2/request-context'
import { defineAuthorizedWorkspaceUseCase, requireCurrentHumanRole } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { workspaceMemberOperations } from '@/lib/workspaces/application/operations'
import { removeWorkspaceMemberRecord } from '@/lib/workspaces/permissions/member-removal-store'

export interface RemoveWorkspaceMemberInput {
  workspaceId: string
  userId: string
  /** The caller's account of the removal, recorded with the audit. */
  context?: V2RequestContext
}

export const removeWorkspaceMember = defineAuthorizedWorkspaceUseCase({
  operation: workspaceMemberOperations.remove,
  resolveContext: ({ input }: { input: RemoveWorkspaceMemberInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  /** Taking access away stays possible in a retired workspace, so an admin can still cut it off. */
  authorizationOptions: {
    delegation: { audience: 'sim:settings', isWithinScope: () => true },
    allowRetired: true,
  },
  async execute({ principal, input, context }) {
    if (!input.userId) throw new OrchestrationError('validation', 'User ID is required')
    /**
     * An organization key was authorized as the organization's own authority over
     * the workspace, which already covers removing anyone; it is no person, so it
     * never leaves on its own.
     */
    const actorId =
      principal.kind === 'organization_api_key' ? null : requirePrincipalSubjectUserId(principal)
    if (actorId !== null && input.userId !== actorId) {
      await requireCurrentHumanRole(actorId, context, 'admin', { allowRetired: true })
    }
    return removeWorkspaceMemberRecord(
      context.workspaceId,
      input.userId,
      actorId,
      principal.kind === 'session' && input.userId === actorId ? principal.sessionId : undefined
    )
  },
  projectAudit: ({ input, context, result }) => ({
    action: AuditAction.MEMBER_REMOVED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: context.workspaceId,
    description: result.selfRemoval
      ? result.organizationRemoval
        ? 'Left the organization'
        : 'Left the workspace'
      : result.organizationRemoval
        ? `Removed member ${result.removedUserId} from the organization`
        : `Removed member ${result.removedUserId} from the workspace`,
    metadata: { ...result, requestContext: input.context ?? null },
  }),
})
