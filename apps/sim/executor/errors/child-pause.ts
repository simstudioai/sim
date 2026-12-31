import { UserFailure } from '@/lib/core/errors/user-failure'
import { blockErrorPrefix } from '@/executor/utils/errors'

const MESSAGE =
  "Approvals and async waits aren't supported inside a called workflow yet. Move this block into the parent workflow."

/**
 * Thrown when a block would pause a run that another workflow called (a Workflow block or a
 * custom block). A called workflow has no resume path: its pause is never saved, so no approval
 * or timer could ever continue it, and the caller would otherwise carry on as if it had finished.
 */
export class ChildWorkflowPauseError extends UserFailure {
  /** Read by `isNonRetryableExecutionError`: trying the block again would only refuse again. */
  readonly retryable = false as const

  /** @param blockName Prefixed to the message; omit inside a handler, where the block executor adds it. */
  constructor(blockName?: string) {
    super(blockName ? `${blockErrorPrefix(blockName)}${MESSAGE}` : MESSAGE)
    this.name = 'ChildWorkflowPauseError'
  }
}

export function isChildWorkflowPauseError(error: unknown): error is ChildWorkflowPauseError {
  return error instanceof ChildWorkflowPauseError
}
