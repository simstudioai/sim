import type { PersistedStreamEventEnvelope } from '@/lib/mothership/request/session/contract'
import type { StreamLoopContext } from '@/app/workspace/[workspaceId]/home/hooks/stream/stream-context'

type RunEvent = Extract<PersistedStreamEventEnvelope, { type: 'run' }>

/**
 * Compaction lifecycle is folded into the model by `reduceEvent` (it opens and
 * closes a `context_compaction` node with titles). This handler reports an
 * applied steer and flushes the serialized snapshot.
 */
export function handleRunEvent(ctx: StreamLoopContext, parsed: RunEvent): void {
  if (parsed.payload.kind === 'steering_applied')
    ctx.deps.onSteeringApplied(parsed.payload.steeringId)
  ctx.ops.flush()
}
