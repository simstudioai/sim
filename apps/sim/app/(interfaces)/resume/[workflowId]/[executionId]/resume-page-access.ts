import type { SessionPrincipal } from '@sim/auth/principal'
import { ForbiddenOperationError } from '@/lib/core/application'
import { asOrchestrationError, type OrchestrationError } from '@/lib/core/orchestration/types'
import { readPausedWorkflowExecution } from '@/lib/workflows/application/read-paused-workflow-execution'
import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'

/** What the resume page shows a viewer: nothing, or the run and why they can't resume it, if they can't. */
type ResumePageAccess = { canRead: false } | { canRead: true; resumeRefusal: string | null }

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

/**
 * Whether a viewer may open a paused run's resume page, and why they can't resume it when they
 * can't. The resume is checked only once the read is allowed, so a refused read always shows the
 * page as unavailable.
 */
export async function readResumePageAccess(
  principal: SessionPrincipal,
  run: { workflowId: string; executionId: string }
): Promise<ResumePageAccess> {
  if (await refusalOf(readPausedWorkflowExecution.authorize({ principal, input: run }))) {
    return { canRead: false }
  }
  const resumeRefusal = await refusalOf(
    resumeWorkflowRun.authorize({
      principal,
      // Authorizing a resume reads only the run, so the pause and input are placeholders.
      input: {
        workflowId: run.workflowId,
        runId: run.executionId,
        contextId: '',
        resumeInput: undefined,
        surface: 'legacy',
      },
    })
  )
  return { canRead: true, resumeRefusal: resumeRefusal ? resumeRefusalHint(resumeRefusal) : null }
}
