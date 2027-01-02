import type { StreamLoopContext } from '@/app/workspace/[workspaceId]/home/hooks/stream/stream-context'

/**
 * The inline error tag is folded into the model by `reduceEvent` (scoped to the erroring lane), and
 * the transcript shows it as the turn's failure notice, with `Try again`. This handler owns the side
 * effects: flag the stream error, then flush the serialized snapshot. It raises no toast: the
 * failure is already on screen where it happened.
 */
export function handleErrorEvent(ctx: StreamLoopContext): void {
  const { state, ops } = ctx
  state.sawStreamError = true
  ops.flush()
}
