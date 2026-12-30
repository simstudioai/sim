import { recordExemptionUse } from '@/lib/permission-groups/exemption-audit'
import {
  type ExemptionUse,
  withExemptionListener,
} from '@/lib/permission-groups/exemption-use.server'
import {
  type AuditedToolCallContext,
  describeToolCall,
} from '@/lib/tool-execution/audit-attribution'
import type { ExecutionContext } from '@/executor/types'

/** Records a call an admin exemption let through, made by a run, a chat turn or a direct request. */
export function recordToolExemptionUse(
  use: ExemptionUse,
  { toolId, context }: { toolId?: string; context: AuditedToolCallContext }
): void {
  const { inRun, metadata } = describeToolCall(context)
  const { workflowId, chatId } = metadata
  recordExemptionUse(use, {
    attempt: { ...(toolId ? { toolId } : {}), ...(inRun ? { workflowId } : { chatId }) },
    occurrence: metadata,
  })
}

/** Runs a workflow, recording the blocks and models an admin exemption lets it use. */
export function withRunExemptionAudit<T>(ctx: ExecutionContext, run: () => T): T {
  const { workspaceId, workflowId, executionId, userId } = ctx
  const { executorDelegationOrigin, copilotToolExecution } = ctx
  return withExemptionListener(
    (use) =>
      recordToolExemptionUse(use, {
        context: {
          workspaceId,
          workflowId,
          executionId,
          userId,
          executorDelegationOrigin,
          copilotToolExecution,
        },
      }),
    run
  )
}
