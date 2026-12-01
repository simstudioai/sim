import { notifyDeprecatedModelUsed } from '@/lib/workflows/notifications/deprecated-model'
import type { ExecutionContext } from '@/executor/types'
import { getModelSunsetStatus } from '@/providers/models'

/**
 * Starts the deprecated-model email for a block's model call, without awaiting it.
 * Runs with a side-effect policy (dry runs, workflow tests) never send it.
 */
export function noticeDeprecatedModel(ctx: ExecutionContext, model: string | undefined): void {
  if (!model || !ctx.workflowId || ctx.sideEffects) return
  if (getModelSunsetStatus(model) !== 'deprecated') return
  void notifyDeprecatedModelUsed({ workflowId: ctx.workflowId, model })
}
