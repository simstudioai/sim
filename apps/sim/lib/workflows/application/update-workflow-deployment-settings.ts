import { AuditAction, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db, workflow } from '@sim/db'
import { assertWorkflowMutable, WorkflowLockedError } from '@sim/platform-authz/workflow'
import { eq } from 'drizzle-orm'
import { ForbiddenOperationError } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import {
  PublicApiNotAllowedError,
  validatePublicApiAllowed,
} from '@/lib/permission-groups/permission-check'
import { notifyWorkflowUpdated } from '@/lib/realtime/notify'
import { defineAuthorizedWorkflowUseCase } from '@/lib/workflows/application/authorized-workflow-use-case'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { resolvePrincipalWorkflowContext } from '@/lib/workflows/application/principal-scope'

export interface UpdateWorkflowPublicApiInput {
  workflowId: string
  assertedWorkspaceId?: string
  isPublicApi: boolean
}

export const updateWorkflowPublicApi = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.updatePublicApi,
  resolveContext: resolvePrincipalWorkflowContext<UpdateWorkflowPublicApiInput>,
  async execute({ principal, input, context }) {
    const actingUserId = requirePrincipalSubjectUserId(principal)
    try {
      await assertWorkflowMutable(context.workflowId)
      if (input.isPublicApi) {
        await validatePublicApiAllowed(actingUserId, context.workspaceId, {
          grants: principalHoldsGrants(principal, actingUserId),
        })
      }
    } catch (error) {
      if (error instanceof WorkflowLockedError) {
        throw new OrchestrationError('locked', error.message)
      }
      if (error instanceof PublicApiNotAllowedError) {
        throw new ForbiddenOperationError(
          'PUBLIC_SHARING_NOT_ALLOWED',
          'Public API access is disabled'
        )
      }
      throw error
    }

    const [updated] = await db
      .update(workflow)
      .set({ isPublicApi: input.isPublicApi })
      .where(eq(workflow.id, context.workflowId))
      .returning({ id: workflow.id })
    if (!updated) throw new OrchestrationError('not_found', 'Workflow not found')
    return {
      workflowId: context.workflowId,
      workflowName: context.workflow.name,
      workspaceId: context.workspaceId,
      isPublicApi: input.isPublicApi,
    }
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.WORKFLOW_PUBLIC_API_TOGGLED,
    resourceType: AuditResourceType.WORKFLOW,
    resourceId: result.workflowId,
    resourceName: result.workflowName,
    description: `${result.isPublicApi ? 'Enabled' : 'Disabled'} public API for workflow "${result.workflowName}"`,
    metadata: { isPublicApi: result.isPublicApi },
  }),
  afterSuccess: ({ result }) => notifyWorkflowUpdated(result.workflowId),
})
