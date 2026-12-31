import { resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { assertWorkflowMutable, WorkflowLockedError } from '@sim/platform-authz/workflow'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import {
  v1RollbackWorkflowBodySchema,
  v1RollbackWorkflowContract,
} from '@/lib/api/contracts/v1/workflows'
import { parseOptionalJsonBody, parseRequest } from '@/lib/api/server'
import { OrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withNamedAttempt } from '@/lib/permission-groups/exemption-audit'
import { withWebhookTriggerAdmission } from '@/lib/workflows/application/deployments'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { performActivateVersion } from '@/lib/workflows/orchestration'
import { findPreviousDeploymentVersion } from '@/lib/workflows/persistence/utils'
import { createApiResponse, getUserLimits } from '@/app/api/v1/logs/meta'
import {
  checkRateLimit,
  createRateLimitResponse,
  requireRateLimitPrincipal,
  v1ValidationErrorResponse,
} from '@/app/api/v1/middleware'
import { resolveV1DeploymentWorkflow } from '@/app/api/v1/workflows/utils'

const logger = createLogger('V1WorkflowRollbackAPI')

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

export const POST = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const requestId = generateRequestId()

    try {
      const rateLimit = await checkRateLimit(request, 'workflow-rollback')
      if (!rateLimit.allowed) {
        return createRateLimitResponse(rateLimit)
      }

      const userId = rateLimit.userId!
      const parsed = await parseRequest(v1RollbackWorkflowContract, request, context, {
        validationErrorResponse: () =>
          NextResponse.json({ error: 'Invalid workflow ID' }, { status: 400 }),
      })
      if (!parsed.success) return parsed.response

      const { id } = parsed.data.params

      const rawBody = await parseOptionalJsonBody(request)
      if (!rawBody.success) return rawBody.response
      const body = v1RollbackWorkflowBodySchema.safeParse(rawBody.data ?? {})
      if (!body.success) {
        return v1ValidationErrorResponse(body.error)
      }

      const target = await resolveV1DeploymentWorkflow(rateLimit, userId, id, 'deploy.api')
      if (!target.ok) return target.response
      const { workflow } = target

      if (!workflow.isDeployed) {
        return NextResponse.json({ error: 'Workflow is not deployed' }, { status: 400 })
      }

      await assertWorkflowMutable(id)

      let version: number
      if (body.data.version !== undefined) {
        version = body.data.version
      } else {
        const previous = await findPreviousDeploymentVersion(id)
        if (!previous.ok) {
          const message =
            previous.reason === 'no_active_version'
              ? 'Workflow has no active deployment to roll back from'
              : 'No previous deployment version to roll back to'
          return NextResponse.json({ error: message }, { status: 400 })
        }
        version = previous.version
      }

      logger.info(`Rolling back workflow ${id} to version ${version} via v1 API`, { userId })

      const principal = requireRateLimitPrincipal(rateLimit)
      const result = await withNamedAttempt(workflowOperations.activateVersion.id, () =>
        withWebhookTriggerAdmission(
          principal,
          { workflowId: id, workspaceId: target.workspaceId },
          (admitVersion) =>
            performActivateVersion({
              workflowId: id,
              version,
              userId,
              auditActor: resolvePrincipalAuditAttribution(principal),
              requestId,
              admitVersion,
            })
        )
      )

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || 'Failed to roll back workflow' },
          { status: statusForOrchestrationError(result.errorCode) }
        )
      }

      const limits = await getUserLimits(userId)
      const apiResponse = createApiResponse(
        {
          data: {
            id,
            isDeployed: Boolean(result.activeDeployment),
            deployedAt: result.deployedAt?.toISOString() ?? null,
            version,
            warnings: result.warnings ?? [],
            activeDeployment: result.activeDeployment ?? null,
            latestDeploymentAttempt: result.latestDeploymentAttempt ?? null,
          },
        },
        limits,
        rateLimit
      )

      return NextResponse.json(apiResponse.body, { headers: apiResponse.headers })
    } catch (error: unknown) {
      if (error instanceof WorkflowLockedError) {
        return NextResponse.json({ error: error.message }, { status: error.status })
      }
      if (error instanceof OrchestrationError) {
        return NextResponse.json(
          { error: error.message },
          { status: statusForOrchestrationError(error.code) }
        )
      }
      const message = getErrorMessage(error, 'Unknown error')
      logger.error('Workflow rollback error', { error: message })
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
