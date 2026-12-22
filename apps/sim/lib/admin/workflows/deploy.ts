import { ADMIN_API_ACTOR_ID } from '@sim/audit'
import {
  AdminOperationFailedError,
  type AdminUseCaseArgs,
  defineAdminUseCase,
} from '@/lib/admin/operation'
import { adminWorkflowOperations } from '@/lib/admin/workflows/operations'
import { requireActiveWorkflow } from '@/lib/admin/workflows/records'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import {
  admitAnyGraph,
  performActivateVersion,
  performFullDeploy,
  performFullUndeploy,
} from '@/lib/workflows/orchestration'

/**
 * The owner of the active workflow. Deploys run as the owner so webhook credential resolution
 * (OAuth token lookups for providers like Airtable or Attio) uses a real user, while `actorId:
 * ADMIN_API_ACTOR_ID` attributes the deployment version and its audit entries to the Admin API.
 */
async function requireWorkflowOwner(workflowId: string): Promise<string> {
  return (await requireActiveWorkflow(workflowId)).userId
}

export const deployAdminWorkflow = defineAdminUseCase(
  adminWorkflowOperations.deploy,
  async ({ input }: AdminUseCaseArgs<{ workflowId: string }>) => {
    const { workflowId } = input
    const result = await performFullDeploy({
      workflowId,
      userId: await requireWorkflowOwner(workflowId),
      requestId: generateRequestId(),
      actorId: ADMIN_API_ACTOR_ID,
      auditActor: { actorId: ADMIN_API_ACTOR_ID },
      admitDraft: admitAnyGraph,
    })

    if (!result.success) {
      if (result.errorCode === 'not_found') {
        throw new OrchestrationError('not_found', 'Workflow state not found')
      }
      if (result.errorCode === 'validation') {
        throw new OrchestrationError('validation', result.error ?? 'Failed to deploy workflow')
      }
      throw new AdminOperationFailedError(result.error || 'Failed to deploy workflow')
    }

    return {
      data: {
        isDeployed: Boolean(result.activeDeployment),
        version: result.version ?? null,
        deployedAt: result.deployedAt?.toISOString() ?? null,
        warnings: result.warnings,
        activeDeployment: result.activeDeployment,
        latestDeploymentAttempt: result.latestDeploymentAttempt,
      },
    }
  }
)

export const undeployAdminWorkflow = defineAdminUseCase(
  adminWorkflowOperations.undeploy,
  async ({ input }: AdminUseCaseArgs<{ workflowId: string }>) => {
    const { workflowId } = input
    const result = await performFullUndeploy({
      workflowId,
      userId: await requireWorkflowOwner(workflowId),
      requestId: generateRequestId(),
      auditActor: { actorId: ADMIN_API_ACTOR_ID },
    })
    if (!result.success) {
      throw new AdminOperationFailedError(result.error || 'Failed to undeploy workflow')
    }
    return { data: { isDeployed: false as const, warnings: result.warnings } }
  }
)

export const activateAdminWorkflowVersion = defineAdminUseCase(
  adminWorkflowOperations.activateVersion,
  async ({ input }: AdminUseCaseArgs<{ workflowId: string; version: number }>) => {
    const { workflowId, version } = input
    const result = await performActivateVersion({
      workflowId,
      version,
      userId: await requireWorkflowOwner(workflowId),
      requestId: generateRequestId(),
      actorId: ADMIN_API_ACTOR_ID,
      auditActor: { actorId: ADMIN_API_ACTOR_ID },
      admitVersion: admitAnyGraph,
    })

    if (!result.success) {
      if (result.errorCode === 'not_found') {
        throw new OrchestrationError('not_found', 'Deployment version not found')
      }
      if (result.errorCode === 'validation') {
        throw new OrchestrationError('validation', result.error ?? 'Failed to activate version')
      }
      throw new AdminOperationFailedError(result.error || 'Failed to activate version')
    }

    return {
      data: {
        success: true as const,
        version,
        deployedAt: result.deployedAt?.toISOString() ?? null,
        warnings: result.warnings,
        activeDeployment: result.activeDeployment,
        latestDeploymentAttempt: result.latestDeploymentAttempt,
      },
    }
  }
)
