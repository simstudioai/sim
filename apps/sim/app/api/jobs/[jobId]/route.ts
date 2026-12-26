import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { WORKSPACE_KEY_SCOPE_DENIED } from '@/lib/api-key/policy-messages'
import { getJobStatusContract } from '@/lib/api/contracts/common'
import { parseRequest } from '@/lib/api/server'
import { checkHybridAuth } from '@/lib/auth/hybrid'
import { userCredentialRefusal } from '@/lib/auth/user-credential-policy'
import { getJobQueue } from '@/lib/core/async-jobs'
import { readableJobError } from '@/lib/core/async-jobs/readable-error'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { createCodedErrorResponse } from '@/app/api/workflows/utils'

const logger = createLogger('TaskStatusAPI')

export const GET = withRouteHandler(
  async (request: NextRequest, context: { params: Promise<{ jobId: string }> }) => {
    const parsed = await parseRequest(getJobStatusContract, request, context)
    if (!parsed.success) return parsed.response
    const { jobId: taskId } = parsed.data.params

    try {
      const authResult = await checkHybridAuth(request, { requireWorkflowId: false })
      if (!authResult.success || !authResult.userId) {
        logger.warn('Unauthorized task status request')
        return createCodedErrorResponse(authResult.error || 'Authentication required', 401)
      }

      const authenticatedUserId = authResult.userId

      const jobQueue = await getJobQueue()
      const job = await jobQueue.getJob(taskId)

      if (!job) {
        return createCodedErrorResponse('Task not found', 404)
      }

      const metadataToCheck = job.metadata

      if (metadataToCheck?.workflowId) {
        const { authorizeWorkflowByWorkspacePermission } =
          await import('@sim/platform-authz/workflow')
        const accessCheck = await authorizeWorkflowByWorkspacePermission({
          userId: authenticatedUserId,
          workflowId: metadataToCheck.workflowId as string,
          action: 'read',
        })
        if (!accessCheck.allowed) {
          logger.warn(`Access denied to workflow ${metadataToCheck.workflowId}`)
          return createCodedErrorResponse('Access denied', 403)
        }

        if (authResult.apiKeyType === 'workspace' && authResult.workspaceId) {
          const { getWorkflowById } = await import('@/lib/workflows/utils')
          const workflow = await getWorkflowById(metadataToCheck.workflowId as string)
          if (!workflow?.workspaceId || workflow.workspaceId !== authResult.workspaceId) {
            return createCodedErrorResponse(WORKSPACE_KEY_SCOPE_DENIED, 403)
          }
        }

        const workflowWorkspaceId = accessCheck.workflow?.workspaceId
        const credentialRefusal =
          workflowWorkspaceId && (await userCredentialRefusal(authResult, workflowWorkspaceId))
        if (credentialRefusal) {
          return createCodedErrorResponse(
            credentialRefusal.message,
            credentialRefusal.status,
            credentialRefusal.details?.code
          )
        }
      } else if (metadataToCheck?.userId && metadataToCheck.userId !== authenticatedUserId) {
        logger.warn(`Access denied to user ${metadataToCheck.userId}`)
        return createCodedErrorResponse('Access denied', 403)
      } else if (!metadataToCheck?.userId && !metadataToCheck?.workflowId) {
        logger.warn(`Access denied to job ${taskId}`)
        return createCodedErrorResponse('Access denied', 403)
      }

      const response: Record<string, unknown> = {
        success: true,
        taskId,
        status: job.status,
        metadata: job.metadata,
      }

      const executionId = job.metadata.correlation?.executionId
      if (executionId) response.executionId = executionId
      if (job.output !== undefined) response.output = job.output
      const error = readableJobError(job)
      if (error !== undefined) response.error = error

      return NextResponse.json(response)
    } catch (error: unknown) {
      const errorMessage = toError(error).message
      logger.error('Error fetching task status:', error)

      if (errorMessage?.includes('not found')) {
        return createCodedErrorResponse('Task not found', 404)
      }

      return createCodedErrorResponse('Failed to fetch task status', 500)
    }
  }
)
