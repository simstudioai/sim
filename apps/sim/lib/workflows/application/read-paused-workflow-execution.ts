import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineAuthorizedWorkflowUseCase } from '@/lib/workflows/application/authorized-workflow-use-case'
import { resolveActiveWorkflowApplicationContext } from '@/lib/workflows/application/context'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'

export interface ReadPausedWorkflowExecutionInput {
  workflowId: string
  executionId: string
  includeTimePauses?: boolean
}

/**
 * A paused execution's pause points and resume queue, as a workflow reader sees them.
 *
 * Never the execution snapshot: it holds every block's state as the run resolved it,
 * secrets included, and run data is otherwise only ever read with those projected out.
 */
export const readPausedWorkflowExecution = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.readPausedExecution,
  resolveContext: ({ input }: { input: ReadPausedWorkflowExecutionInput }) =>
    resolveActiveWorkflowApplicationContext({ workflowId: input.workflowId }),
  async execute({ context, input }) {
    const view = await PauseResumeManager.getPausedExecutionView({
      workflowId: context.workflowId,
      executionId: input.executionId,
      includeTimePauses: input.includeTimePauses,
    })
    if (!view) throw new OrchestrationError('not_found', 'Paused execution not found')
    return view
  },
})
