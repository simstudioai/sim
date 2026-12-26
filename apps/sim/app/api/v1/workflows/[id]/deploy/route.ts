import { resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { assertWorkflowMutable, WorkflowLockedError } from '@sim/platform-authz/workflow'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import {
  v1DeployWorkflowBodySchema,
  v1DeployWorkflowContract,
  v1UndeployWorkflowContract,
} from '@/lib/api/contracts/v1/workflows'
import { parseOptionalJsonBody, parseRequest } from '@/lib/api/server'
import { OrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withNamedAttempt } from '@/lib/permission-groups/exemption-audit'
import { captureServerEvent } from '@/lib/posthog/server'
import { withWebhookTriggerAdmission } from '@/lib/workflows/application/deployments'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { performFullDeploy, performFullUndeploy } from '@/lib/workflows/orchestration'
import { createApiResponse, getUserLimits } from '@/app/api/v1/logs/meta'
import {
  checkRateLimit,
  createRateLimitResponse,
  requireRateLimitPrincipal,
  v1ValidationErrorResponse,
} from '@/app/api/v1/middleware'
import { resolveV1DeploymentWorkflow } from '@/app/api/v1/workflows/utils'

const logger = createLogger('V1WorkflowDeployAPI')

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

export const POST = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const requestId = generateRequestId()

    try {
      const rateLimit = await checkRateLimit(request, 'workflow-deploy')
      if (!rateLimit.allowed) {
        return createRateLimitResponse(rateLimit)
      }

      const userId = rateLimit.userId!
      const parsed = await parseRequest(v1DeployWorkflowContract, request, context, {
        validationErrorResponse: () =>
          NextResponse.json({ error: 'Invalid workflow ID' }, { status: 400 }),
      })
      if (!parsed.success) return parsed.response

      const { id } = parsed.data.params

      const rawBody = await parseOptionalJsonBody(request)
      if (!rawBody.success) return rawBody.response
      const body = v1DeployWorkflowBodySchema.safeParse(rawBody.data ?? {})
      if (!body.success) {
        return v1ValidationErrorResponse(body.error)
      }

      const target = await resolveV1DeploymentWorkflow(rateLimit, userId, id, 'deploy.api')
      if (!target.ok) return target.response

      await assertWorkflowMutable(id)

      logger.info(`Deploying workflow ${id} via v1 API`, { userId })

      const principal = requireRateLimitPrincipal(rateLimit)
      const result = await withNamedAttempt(workflowOperations.deploy.id, () =>
        withWebhookTriggerAdmission(
          principal,
          { workflowId: id, workspaceId: target.workspaceId },
          (admit) =>
            performFullDeploy({
              workflowId: id,
              userId,
              auditActor: resolvePrincipalAuditAttribution(principal),
              versionName: body.data.name,
              versionDescription: body.data.description ?? undefined,
              requestId,
              admitDraft: admit,
            })
        )
      )

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || 'Failed to deploy workflow' },
          { status: statusForOrchestrationError(result.errorCode) }
        )
      }

      const isDeployed = Boolean(result.activeDeployment)

      const limits = await getUserLimits(userId)
      const apiResponse = createApiResponse(
        {
          data: {
            id,
            isDeployed,
            deployedAt: result.deployedAt?.toISOString() ?? null,
            version: result.version,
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
      logger.error('Workflow deploy error', { error: message })
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)

export const DELETE = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const requestId = generateRequestId()

    try {
      const rateLimit = await checkRateLimit(request, 'workflow-deploy')
      if (!rateLimit.allowed) {
        return createRateLimitResponse(rateLimit)
      }

      const userId = rateLimit.userId!
      const parsed = await parseRequest(v1UndeployWorkflowContract, request, context, {
        validationErrorResponse: () =>
          NextResponse.json({ error: 'Invalid workflow ID' }, { status: 400 }),
      })
      if (!parsed.success) return parsed.response

      const { id } = parsed.data.params

      const target = await resolveV1DeploymentWorkflow(rateLimit, userId, id, 'deploy.api')
      if (!target.ok) return target.response
      const { workflow, workspaceId } = target

      if (!workflow.isDeployed) {
        return NextResponse.json({ error: 'Workflow is not deployed' }, { status: 400 })
      }

      await assertWorkflowMutable(id)

      logger.info(`Undeploying workflow ${id} via v1 API`, { userId })

      const result = await performFullUndeploy({
        workflowId: id,
        userId,
        auditActor: resolvePrincipalAuditAttribution(requireRateLimitPrincipal(rateLimit)),
        requestId,
      })
      if (!result.success) {
        return NextResponse.json(
          { error: result.error || 'Failed to undeploy workflow' },
          { status: 500 }
        )
      }

      captureServerEvent(
        userId,
        'workflow_undeployed',
        { workflow_id: id, workspace_id: workspaceId },
        { groups: { workspace: workspaceId } }
      )

      const limits = await getUserLimits(userId)
      const apiResponse = createApiResponse(
        {
          data: {
            id,
            isDeployed: false,
            deployedAt: null,
            warnings: result.warnings ?? [],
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
      const message = getErrorMessage(error, 'Unknown error')
      logger.error('Workflow undeploy error', { error: message })
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
