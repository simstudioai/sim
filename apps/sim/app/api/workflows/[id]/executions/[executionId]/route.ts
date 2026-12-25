import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { getWorkflowExecutionContract } from '@/lib/api/contracts/workflows'
import { parseRequest } from '@/lib/api/server'
import { capabilityGovernedAuthUserId } from '@/lib/auth/hybrid'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  FUNCTIONAL_OUTPUTS_UNAVAILABLE_MESSAGE,
  FunctionalOutputsUnavailableError,
} from '@/lib/logs/execution/functional-outputs'
import { authenticatedPerson, NO_PERSON } from '@/lib/permission-groups/governed-subject'
import { getWorkflowExecutionStatus } from '@/lib/workflows/executor/execution-status'
import { validateWorkflowAccess } from '@/app/api/workflows/middleware'

const logger = createLogger('WorkflowExecutionStatusAPI')

export const GET = withRouteHandler(
  async (
    request: NextRequest,
    context: { params: Promise<{ id: string; executionId: string }> }
  ) => {
    const parsed = await parseRequest(getWorkflowExecutionContract, request, context)
    if (!parsed.success) return parsed.response
    const { id: workflowId, executionId } = parsed.data.params
    const { includeOutput, selectedOutputs } = parsed.data.query

    const access = await validateWorkflowAccess(request, workflowId)
    if (access.error) {
      return NextResponse.json(
        { error: access.error.message, details: access.error.details },
        { status: access.error.status }
      )
    }

    const viewerUserId = capabilityGovernedAuthUserId(access.auth)
    let status
    try {
      status = await getWorkflowExecutionStatus({
        workflowId,
        executionId,
        includeOutput,
        selectedOutputs,
        workspaceId: access.workflow.workspaceId,
        /**
         * A session or personal key reads as its person, whose grants count; a workspace key is
         * held to the workspace's group alone; an internal executor call reads whole.
         */
        viewer: viewerUserId
          ? authenticatedPerson(viewerUserId)
          : access.auth?.apiKeyType === 'workspace'
            ? NO_PERSON
            : null,
      })
    } catch (error) {
      if (error instanceof FunctionalOutputsUnavailableError) {
        return NextResponse.json({ error: FUNCTIONAL_OUTPUTS_UNAVAILABLE_MESSAGE }, { status: 409 })
      }
      throw error
    }

    if (!status) {
      return NextResponse.json({ error: 'Execution not found' }, { status: 404 })
    }
    logger.debug('Fetched execution status', {
      workflowId,
      executionId,
      status: status.status,
      paused: !!status.paused,
    })

    return NextResponse.json(status)
  }
)
