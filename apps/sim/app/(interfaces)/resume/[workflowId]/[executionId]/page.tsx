import type { SessionPrincipal } from '@sim/auth/principal'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { ForbiddenOperationError } from '@/lib/core/application'
import { asOrchestrationError, type OrchestrationError } from '@/lib/core/orchestration/types'
import { readPausedWorkflowExecution } from '@/lib/workflows/application/read-paused-workflow-execution'
import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'
import { ResumeExecutionUnavailable } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-execution-unavailable'
import ResumeExecutionPage from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-page-client'

export const metadata: Metadata = {
  title: 'Resume Execution',
  robots: { index: false, follow: false },
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageParams {
  workflowId: string
  executionId: string
}

/** The refusal an authorization answered with, or null when it admits the viewer. */
async function refusalOf(authorization: Promise<void>): Promise<OrchestrationError | null> {
  try {
    await authorization
    return null
  } catch (error) {
    const refusal = asOrchestrationError(error)
    if (refusal?.code === 'forbidden' || refusal?.code === 'not_found') return refusal
    throw error
  }
}

/** A refused resume as the viewer reads it: a named cause's own message, else a neutral line. */
function resumeRefusalHint(refusal: OrchestrationError): string {
  if (!(refusal instanceof ForbiddenOperationError)) return "You can't resume this run."
  return refusal.detailCode === 'INSUFFICIENT_WORKSPACE_ROLE'
    ? 'You need edit access to resume this run.'
    : refusal.message
}

export default async function ResumeExecutionPageWrapper({
  params,
  searchParams,
}: {
  params: Promise<PageParams>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const resolvedParams = await params
  const resolvedSearchParams = await searchParams

  const { workflowId, executionId } = resolvedParams
  const initialContextIdParam = resolvedSearchParams?.contextId
  const initialContextId = Array.isArray(initialContextIdParam)
    ? initialContextIdParam[0]
    : initialContextIdParam
  const resumePath = `/resume/${encodeURIComponent(workflowId)}/${encodeURIComponent(executionId)}${
    initialContextId ? `?${new URLSearchParams({ contextId: initialContextId })}` : ''
  }`
  const session = await getSession()
  if (!session?.user?.id) {
    redirect(`/login?callbackUrl=${encodeURIComponent(resumePath)}`)
  }
  if (!session.session?.id) throw new Error('Authenticated session is missing its session ID')

  const principal: SessionPrincipal = {
    kind: 'session',
    userId: session.user.id,
    sessionId: session.session.id,
  }
  const readRefusal = await refusalOf(
    readPausedWorkflowExecution.authorize({ principal, input: { workflowId, executionId } })
  )
  if (readRefusal) return <ResumeExecutionUnavailable />
  const resumeRefusal = await refusalOf(
    resumeWorkflowRun.authorize({
      principal,
      // Authorizing a resume reads only the run, so the pause and input are placeholders.
      input: {
        workflowId,
        runId: executionId,
        contextId: '',
        resumeInput: undefined,
        surface: 'legacy',
      },
    })
  )

  return (
    <ResumeExecutionPage
      key={`${workflowId}:${executionId}:${initialContextId ?? ''}`}
      params={resolvedParams}
      initialContextId={initialContextId}
      resumeRefusal={resumeRefusal ? resumeRefusalHint(resumeRefusal) : null}
    />
  )
}
