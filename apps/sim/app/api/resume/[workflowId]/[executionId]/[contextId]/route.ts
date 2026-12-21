import { describePrincipalAuth } from '@sim/auth/principal'
import { setRequestAuth } from '@sim/logger'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import {
  getPauseContextDetailContract,
  resumeWorkflowExecutionContextContract,
} from '@/lib/api/contracts/workflows'
import { parseRequest } from '@/lib/api/server'
import { InternalUnauthenticatedError } from '@/lib/api/server/routes'
import { withRequestId } from '@/lib/api/server/routes/request-id'
import { SSE_HEADERS } from '@/lib/core/utils/sse'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  internalWorkflowErrorPolicies,
  internalWorkflowSessionOrApiKeyAuth,
} from '@/lib/workflows/api'
import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import {
  ResumeWorkflowExecutionError,
  type ResumeWorkflowExecutionResult,
} from '@/lib/workflows/executor/resume-execution'
import { agentStreamProtocolResponseHeaders } from '@/lib/workflows/streaming/streaming'
import { validateWorkflowAccess } from '@/app/api/workflows/middleware'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function presentResumeResult(
  result: ResumeWorkflowExecutionResult,
  request: NextRequest
): NextResponse {
  switch (result.kind) {
    case 'queued':
      return NextResponse.json({
        status: 'queued',
        executionId: result.executionId,
        queuePosition: result.queuePosition,
        message: 'Resume queued. It will run after current resumes finish.',
      })
    case 'stream':
      return new NextResponse(result.stream, {
        headers: {
          ...SSE_HEADERS,
          ...agentStreamProtocolResponseHeaders({ requestHeaders: request.headers }),
          'X-Execution-Id': result.executionId,
        },
      })
    case 'sync':
      // Legacy contract: a failed run answers 400 with an error body, never a run payload.
      if (result.status === 'failed') {
        return NextResponse.json(
          { error: typeof result.error === 'string' ? result.error : 'Resume execution failed' },
          { status: 400 }
        )
      }
      return NextResponse.json({
        success: result.success,
        status: result.status,
        executionId: result.executionId,
        output: result.output,
        error: result.error,
        metadata: result.metadata,
      })
    case 'async':
      return NextResponse.json(
        {
          success: true,
          async: true,
          jobId: result.jobId,
          executionId: result.executionId,
          message: 'Resume execution queued',
          statusUrl: `${getBaseUrl()}/api/jobs/${result.jobId}`,
        },
        { status: 202 }
      )
    case 'started':
      return NextResponse.json({
        status: 'started',
        executionId: result.executionId,
        message: 'Resume execution started.',
      })
  }
}

/**
 * Raw `withRouteHandler`: a resume can answer with an SSE stream as well as JSON,
 * which the JSON route builder cannot express. Admission still goes through
 * `resumeWorkflowRun`, so this surface enforces the same write policy as v2.
 */
export const POST = withRouteHandler(
  async (
    request: NextRequest,
    context: {
      params: Promise<{ workflowId: string; executionId: string; contextId: string }>
    }
  ) => {
    try {
      const principal = await internalWorkflowSessionOrApiKeyAuth.authenticate(
        request,
        await context.params
      )
      setRequestAuth(describePrincipalAuth(principal))

      const parsed = await parseRequest(resumeWorkflowExecutionContextContract, request, context)
      if (!parsed.success) return parsed.response
      const { workflowId, executionId, contextId } = parsed.data.params

      let payload: unknown = {}
      try {
        payload = await request.json()
      } catch {
        payload = {}
      }
      const resumeInput =
        typeof payload === 'object' && payload !== null && 'input' in payload
          ? payload.input
          : (payload ?? {})

      const result = await resumeWorkflowRun.execute({
        principal,
        input: {
          workflowId,
          runId: executionId,
          contextId,
          resumeInput,
          surface: 'legacy',
        },
        request,
      })
      return presentResumeResult(result, request)
    } catch (error) {
      if (error instanceof InternalUnauthenticatedError) {
        return NextResponse.json(withRequestId({ error: error.message }), { status: 401 })
      }
      const projected = internalWorkflowErrorPolicies.concealRunAuthorization.project(error)
      if (projected) {
        return NextResponse.json(withRequestId(projected.body), {
          status: projected.status,
          headers: projected.headers,
        })
      }
      if (error instanceof ResumeWorkflowExecutionError) {
        // Keep the status so a retryable 503 stays retryable; only the message is withheld.
        const message = error.safeForPublicApi ? error.message : 'Internal server error'
        return NextResponse.json({ error: message }, { status: error.statusCode })
      }
      throw error
    }
  }
)

export const GET = withRouteHandler(
  async (
    request: NextRequest,
    context: {
      params: Promise<{ workflowId: string; executionId: string; contextId: string }>
    }
  ) => {
    const { workflowId: requestedWorkflowId } = await context.params
    const access = await validateWorkflowAccess(request, requestedWorkflowId)
    if (access.error) {
      return NextResponse.json(
        { error: access.error.message, details: access.error.details },
        { status: access.error.status }
      )
    }

    const parsed = await parseRequest(getPauseContextDetailContract, request, context)
    if (!parsed.success) return parsed.response
    const { workflowId, executionId, contextId } = parsed.data.params

    const detail = await PauseResumeManager.getPauseContextDetail({
      workflowId,
      executionId,
      contextId,
      includeTimePauses: parsed.data.query.includeTimePauses,
    })

    if (!detail) {
      return NextResponse.json({ error: 'Pause context not found' }, { status: 404 })
    }

    return NextResponse.json(detail)
  }
)
