import { notifyDeprecatedModelUsed } from '@/lib/workflows/notifications/deprecated-model'
import type { ExecutionContext } from '@/executor/types'
import { getModelSuccessor, getModelSunsetStatus } from '@/providers/models'

/**
 * Starts the deprecated-model email for a block's model call, without awaiting it:
 * Agent, Router and Evaluator calls, and tool-backed blocks with a `model` input
 * (Translate's `llm_chat`).
 * Runs with a side-effect policy (dry runs, workflow tests) never send it.
 *
 * `runsOn` is the model the call actually runs on instead, or null when it still calls
 * the retired one. It defaults to the catalog successor, which `executeProviderRequest`
 * always swaps in; a caller that decides for itself (Pi) passes its own answer.
 */
export function noticeDeprecatedModel(
  ctx: ExecutionContext,
  model: string | null | undefined,
  runsOn: string | null = getModelSuccessor(model) ?? null
): void {
  if (!model || !ctx.workflowId || ctx.sideEffects) return
  if (getModelSunsetStatus(model) !== 'deprecated') return
  void notifyDeprecatedModelUsed({ workflowId: ctx.workflowId, model, successor: runsOn })
}
